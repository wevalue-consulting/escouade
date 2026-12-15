<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 05 · Grist et Docs, briques de La Suite numérique

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), les
deux revues Elephant-Goldfish, puis le retour de la session de pilotage de Félix sur la PR
[#72](https://github.com/wevalue-consulting/escouade/pull/72).

Spec 17 (décidée le 7 décembre 2026, pas encore livrée) : sur une instance à services, une
organisation Grist et un compte de service par service remplacent la seule organisation réservée
(question 9). Voir la [spec 17](17-cloisonnement-entre-services.md).

Étape : v1 pour Grist sur la première instance, pilote administration pour Docs. Lot : briques
publiques.

## Pourquoi

Une administration veut des collègues IA qui travaillent dans les outils qu'elle utilise déjà, ceux de
La Suite numérique, plutôt que dans ceux d'un éditeur étranger. Grist (tableaux) et Docs (documents)
sont les deux premiers.

## Objectifs et non-objectifs

Objectifs :

- Grist sur la première instance : un collègue IA lit un tableau sans demander et le met à jour après
  validation, que la Vigilance renforcée soit activée ou non.
- Docs pour le pilote : un collègue IA lit et crée des documents avec le compte de la personne, en
  passant par ProConnect.

Non-objectifs :

- Supprimer quoi que ce soit dans Grist ou Docs : aucun outil de suppression n'existe.
- Docs sur une instance sans ProConnect : #64 décrit ce qu'il lui faudrait
  (un fournisseur d'identité que Docs interroge). À reprendre dans une spec à part si son exploitant le
  décide.
- Fichiers, Tchap et Visio : une spec chacun, plus tard, dans cet ordre.

## Termes

- **Espace Grist** : une organisation Grist (un site d'équipe, à l'adresse `/o/<nom>/`), réservée à
  Escouade. Ce n'est pas un workspace, qui est un dossier dans une organisation. Même sens que dans
  [#87](https://github.com/wevalue-consulting/escouade/issues/87) et sa PR
  [#117](https://github.com/wevalue-consulting/escouade/pull/117).
- **Compte de service** : un compte Grist sans connexion à l'écran, qui n'a qu'une clé d'API
  (`GRIST_ENABLE_SERVICE_ACCOUNTS`, choix de #117).

## Ce qui existe déjà

- **Grist en local** : `docker/mcp/` lance Grist et un serveur MCP communautaire
  (`grist-mcp-server`), ajouté par adresse. Un collègue IA y a lu un tableau, et une écriture a
  demandé une validation. C'est une pile d'essai : image `grist:latest`, paquet npm téléchargé à
  chaque démarrage, Grist sans connexion (une seule personne), pas de sauvegarde. L'écriture n'a été
  essayée qu'avec un petit modèle local (`qwen3:8b`), qui donnait le nom du document au lieu de son
  identifiant et devinait les colonnes (`docs/souverainete/plan-retrait-intelligence.md`).
- **Grist en images figées** : la PR #117 (issue #87), fusionnée le 4 décembre 2026, livre
  `docker/grist/`, image `grist-oss` épinglée par empreinte, connexion OIDC, gVisor, sauvegarde et
  restauration.
- **Le classement des outils** (`classifyTool`, `server/src/plugins/catalogue.ts:1039`) : tout outil
  d'un serveur ajouté par adresse est une écriture, faute d'entrée de catalogue revue qui nomme ses
  lectures. Ce que cela donne dépend de la Vigilance renforcée (`approval_preferences.enabled`,
  désactivée par défaut, `server/src/approvals/service.ts:211`) :
  - désactivée, une écriture ne demande une validation que si elle supprime, envoie, partage,
    publie ou paie (`server/src/approvals/policy.ts:1129-1144`). Par ce serveur, une mise à jour
    Grist passe donc sans carte ;
  - activée, chaque appel demande une carte, lecture comprise.
  Dans les deux cas, un spécialiste consulté (spec 01) n'en voit aucun : il n'a que les outils
  qu'une entrée revue nomme en lecture (`reviewedRead`, `catalogue.ts:1149-1157`).
- **Les outils toujours soumis** : un outil que son entrée nomme dans `alwaysAsk` affiche une carte
  fermée (« Autoriser une fois » ou « Refuser »), vigilance ou non (`alwaysAsks`,
  `server/src/approvals/always-ask.ts:35`). C'est le cas de `create_event` d'Outlook
  (`catalogue.ts:757`) et de `create_document` de Docs (`catalogue.ts:808`). Avec `shownWholeWhen`,
  l'appel est refusé avant la carte si elle ne le montrerait pas en entier
  (`notShownWholeRefusal`, `always-ask.ts:63-74`) : au plus 20 éléments par liste, 20 champs par
  objet, 2 000 caractères par texte (`approvalPreview`, `approvals/types.ts:609-651`).
- **Une entrée réglée par le déploiement** : l'entrée Docs a `host: null` et
  `configuredBy: "lasuite"` (`catalogue.ts:146`, `:784-785`). Son hôte est celui que l'exploitant
  écrit dans la configuration, relu à chaque usage, jamais celui d'un appelant ni de la base
  (`hostAdmissible` et `resolveServerUrl`, `catalogue.ts:968-1009`). Tant que la configuration
  manque ou ne vaut rien, l'application est fermée et le dit (`closedEntryRefusal`,
  `catalogue.ts:934-947`). Les règles d'une adresse sont dans `server/src/plugins/lasuite.ts:70-112` :
  https, ou http pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; ni identifiant, ni paramètre, ni
  fragment ; jamais l'adresse des identifiants du cloud.
- **Le branchement d'une application** : un hôte nommé dans `MCP_ALLOWED_HOSTS`, puis l'application
  ajoutée et ses outils accordés par un administrateur, dans Administration > Applications. Le paquet
  de l'instance refuse exprès d'ajouter une application ou d'en accorder les outils
  (`server/src/tenant-package.ts`).
- **Les jetons d'accès par personne** : Escouade sait garder un jeton d'accès par personne pour une
  application (`mcp_user_token`, mode de compte par personne).
- **Docs, dans `main`** depuis la PR [#64](https://github.com/wevalue-consulting/escouade/pull/64)
  (issue [#7](https://github.com/wevalue-consulting/escouade/issues/7)) : une application servie
  par Escouade, sans serveur MCP (`server/src/plugins/lasuite-docs.ts`), qui présente le jeton OIDC
  de la personne à l'API externe de Docs. Lectures libres ; une seule écriture, `create_document`,
  toujours soumise ; pas de suppression. Délai de 30 secondes par requête, 25 résultats par page
  (`lasuite-docs.ts:39`, `:42`). Une pile locale reproductible, Docs et Keycloak (`docker/lasuite/`),
  et des tests contre un faux Docs. Essayée de bout en bout avec Keycloak, pas avec ProConnect. La PR
  établit que ProConnect n'offre pas `offline_access` et que ses jetons de renouvellement sont
  courts : sous ProConnect, la personne se reconnecte à Docs quand le sien expire. Aujourd'hui, un
  jeton refusé donne au modèle un texte en anglais (`lasuite-docs.ts:171-173`).
- **La taille d'un résultat** : ce que lit le modèle est coupé à 20 000 caractères, et la coupure est
  dite (`MAX_RESULT_CHARS`, `server/src/plugins/mcp.ts:32`).

## Ce qu'on ajoute

### 1. Grist sur la première instance (v1)

- **Grist en images figées** (arbitrage de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : une composition générique dans le
  dépôt `escouade`, sous `docker/grist/`, avec une image Grist construite une fois, sans
  téléchargement au démarrage, la connexion des personnes et une sauvegarde de ses documents. Grist
  exécute les formules en Python : il tourne avec son bac à sable gVisor, la fonction `REQUEST`
  coupée. Décision du pilotage (4 décembre 2026, PR #117) : le conteneur de Grist tourne sous `runc`,
  durci, et les formules dans le gVisor que livre l'image de Grist. Ce gVisor est un fork de mars
  2022, sans les protections qui demandent des privilèges : une formule qui en sortirait aurait les
  droits de l'utilisateur `grist` dans le conteneur. Le guide RSSI le dit. Un `runsc` à jour dans le
  conteneur est écarté, sans essai, par la comparaison de `docs/grist.md` ([#129](https://github.com/wevalue-consulting/escouade/issues/129)) : il affaiblirait l'isolement de Node face à l'hôte. Toute administration peut reprendre la composition. Elle n'a pas de serveur MCP. La
  sauvegarde, choix de #117 confirmé (décision de Yacine, mainteneur, le 4 décembre 2026) : chaque jour, gardée 30 jours, copiée
  vers un stockage S3 compatible si `SAUVEGARDE_S3_BUCKET` est posée, sinon sur le volume local, ce
  que le guide RSSI signale.
- **Une application Grist servie par Escouade, à la place du serveur MCP** (arbitrage de Félix,
  commentaire du 4 décembre sur #72) : Escouade appelle lui-même l'API de Grist. Le modèle est
  l'application Docs, désormais dans `main` : un transport dans le processus et une entrée réglée
  par le déploiement.
  - Un transport `grist` (`server/src/plugins/grist.ts`), inscrit dans
    `server/src/plugins/transport.ts` comme `lasuite-docs` (l.149 et l.182).
  - Une entrée de catalogue revue `grist` : `host: null`, `configuredBy: "grist"`, chemin `/api`,
    `transport: "grist"`. Elle nomme ses lectures (`readTools`) et ses écritures (`writeTools`) :
    un collègue IA lit sans demander, et un spécialiste consulté peut lire Grist (spec 01).
  - Les deux écritures sont dans `alwaysAsk` : chaque écriture affiche une carte fermée, même
    Vigilance renforcée désactivée, comme `create_event` et `create_document`. Phrase de la carte
    (`alwaysAskReasons`) : « L'enregistrement est écrit dans Grist et aussitôt visible de toutes les
    personnes qui ont accès au document. Chaque écriture vous est soumise. »
  - `shownWholeWhen` nomme `docId` pour les deux écritures. Comme `docId` est toujours donné, une
    écriture que la carte ne montrerait pas en entier est toujours refusée avant la carte : la
    personne ne valide jamais un tableau coupé.
- **La configuration de Grist**, lue par un module `server/src/plugins/grist-config.ts` sur le modèle
  de `lasuite.ts`, à chaque usage, jamais mise en cache. Trois variables, propres au déploiement :

  | Variable | Contenu | Règle |
  |---|---|---|
  | `LASUITE_GRIST_URL` | L'origine de Grist, sans chemin : `http://grist:8484` sur un réseau interne. | Celles de `laSuiteUrlRefusal` (`lasuite.ts:70-112`) : https, ou http seulement pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; ni identifiant, ni paramètre, ni fragment ; jamais l'adresse des identifiants du cloud. |
  | `LASUITE_GRIST_API_KEY` | La clé du compte de service. | Jamais dans la base, jamais écrite dans un journal ni un résultat, envoyée seulement à l'origine ci-dessus, en `Authorization: Bearer`. |
  | `LASUITE_GRIST_ORG` | Le nom de l'organisation réservée, tel qu'il paraît dans `/o/<nom>/`. | Lettres minuscules, chiffres et tirets. |

  L'hôte de l'entrée n'est que l'origine lue là : `hostAdmissible` et `resolveServerUrl` reçoivent
  une branche `configuredBy: "grist"`, comme celle de La Suite. La clé ne passe pas par le coffre des
  clés du déploiement : la vérification « clé manquante » (`server/src/plugins/app-access.ts:308`)
  lit sa présence dans la configuration pour cette entrée.
- **Variable absente ou invalide** : l'application est fermée, et le serveur démarre quand même,
  comme pour Docs. `closedEntryRefusal` rend la phrase, qui nomme la variable.
  - Le modèle lit : « Refused. Grist n'est pas configuré sur ce déploiement :
    LASUITE_GRIST_URL n'est pas posée. Rien n'a été envoyé à Grist. » (ou la variable en cause et
    la règle qu'elle ne suit pas).
  - L'administrateur lit, dans Administration > Applications : « Grist n'est pas configuré :
    posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du
    serveur, puis redémarrez Escouade. »
- **Ses outils et leurs limites**. Aucun outil ne supprime, ne touche au schéma ni aux formules : ils
  n'existent pas. Le bac à sable public s'en sert avec un document pris dans la session, sans outil
  de liste (spec 04).

  | Outil | Effet | Ce qu'il fait | Limite |
  |---|---|---|---|
  | `list_documents` | lecture | Les documents de l'organisation réservée, avec leur dossier. | 100 documents. |
  | `list_tables` | lecture | Les tables d'un document et leurs colonnes, avec pour chacune son type et si c'est une formule. | 100 tables. |
  | `read_records` | lecture | Les enregistrements d'une table, avec un filtre par valeurs exactes et un tri. | 100 enregistrements par appel ; le résultat dit s'il y en a d'autres. |
  | `add_records` | écriture, toujours soumise | Ajoute des enregistrements. | 20 enregistrements par appel, 20 champs chacun, textes de 2 000 caractères au plus. |
  | `update_records` | écriture, toujours soumise | Compare les valeurs vérifiées avant accord et met à jour une ligne par son identifiant. | Une ligne par appel, 20 champs, textes de 2 000 caractères au plus. Les lots restent manuels (#1093). |

  Pour tous : délai de 30 secondes par requête, comme Docs ; corps de réponse lu par morceaux et
  arrêté à 2 000 000 de caractères, comme `MAX_DOCS_RESPONSE_CHARS` (`lasuite-docs.ts:192`) ;
  résultat coupé à 20 000 caractères pour le modèle (`MAX_RESULT_CHARS`), coupure dite. Un
  identifiant de document n'est fait que de lettres et de chiffres, un identifiant de table que de
  lettres, chiffres et `_` : aucun ne change de segment dans l'adresse. Aucune redirection n'est
  suivie. Une écriture qui nomme une colonne de formule est refusée avant la carte.
- **Le document vérifié à chaque appel**. Avant toute lecture ou écriture, l'application demande à
  Grist l'organisation du document, et refuse s'il n'est pas dans l'organisation réservée. La
  vérification est nécessaire : #117 relève que Grist ouvre aussi au compte de service les documents
  publics de toute organisation, et ceux partagés directement avec lui. L'appel de Grist qui donne
  l'organisation (`GET /api/docs/{docId}`, champ `workspace.org`) est à confirmer contre Grist
  1.7.23 dans l'issue.
- **Les textes de refus**, que lit le modèle, après le marqueur `Refused.` que l'interface reconnaît
  (`REFUSAL_MARKER`, `server/src/plugins/tools.ts:52`) :
  - document hors de l'espace : « Ce document n'est pas dans l'espace Grist d'Escouade. Rien n'a
    été lu ni écrit. N'utilise que les documents que donne list_documents. » ;
  - colonne de formule : « La colonne <colonne> est calculée par une formule : un collègue IA n'y
    écrit pas. Rien n'a été écrit. » ;
  - trop d'enregistrements à ajouter : « Au plus 20 enregistrements par écriture, pour que la personne les lise
    tous sur la carte. Rien n'a été écrit. Découpe l'écriture. » ;
  - Grist ne répond pas à un ajout : « Grist n'a pas répondu en 30 secondes. Rien ne dit que l'écriture a eu
    lieu : relis les enregistrements avant de réessayer. »
  - Pour les mises à jour, refuser les lots sans proposer de les découper. Si le reçu est perdu
    ou si la vérification échoue, demander à la personne de vérifier dans Grist sans relancer.
    La lecture de contrôle doit être autorisée sans autre accord avant de montrer les valeurs
    et de reprendre la correction. Sinon, la personne garde la main dans Grist (#1093).
- **Une clé de service limitée à l'espace Grist réservé** à Escouade (même arbitrage). Dans Grist,
  une clé appartient à un compte et porte tous ses droits : c'est donc la clé d'un compte de service,
  membre éditeur de cette seule organisation, créé par un administrateur durable de Grist, avec une
  date d'expiration, dont la clé est changée selon le guide RSSI (choix de #117). La règle est écrite
  dans le guide RSSI (`docs/guide/rssi.md`) : ne mettre dans cet espace que ce que tous les agents
  de l'instance peuvent voir par un collègue IA.
- **Sur une instance**, la composition tourne à côté d'Escouade, sur le réseau interne. Ce qui
  est propre à l'instance (adresses, secrets, nom de l'organisation réservée) vit dans le dépôt privé
  de l'exploitant. Un administrateur active l'application Grist et accorde ses outils, pas à pas
  selon le guide administrateurs, avec captures. Une restauration de sauvegarde est essayée une fois.
- Le registre d'Escouade dit qui a demandé chaque écriture ; celui de Grist n'en voit que la clé de
  service.

### 2. Docs avec ProConnect (pilote administration)

L'application Docs de #64 fonctionne avec un fournisseur d'identité qui donne à Escouade un jeton
d'accès que Docs accepte. Avant d'engager le pilote :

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
  refuse, et la carte propose « Reconnecter Docs ». Pour une exécution sans la personne (routine,
  passage de relais livré plus tard), la tâche s'arrête et le dit à la personne, qui reconnecte Docs
  puis relance. Les textes remplacent celui de `lasuite-docs.ts:171-173` :
  - le modèle lit : « Refused. La connexion de cette personne à Docs a expiré, et Docs ne l'accepte
    plus. Rien n'a été envoyé à Docs. Dis-lui de reconnecter Docs, puis de relancer sa demande. » ;
  - la personne lit, sur la carte : « Votre connexion à Docs a expiré. Reconnectez-la pour que
    <collègue IA> continue. », avec le bouton « Reconnecter Docs » ;
  - sans la personne, dans la conversation : « <collègue IA> n'a pas pu continuer : votre
    connexion à Docs a expiré. Reconnectez Docs, puis relancez la demande. »

## Autres voies écartées

1. **Une clé d'API Grist par personne.** Le registre de Grist dirait qui a écrit. Écartée pour la v1
   (arbitrage de Félix, [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : chaque
   Valuer devrait créer sa clé dans Grist et la coller dans Escouade. La clé de service limitée à un
   espace réservé borne ce que voit un collègue IA sans cette étape. À reprendre pour le pilote si
   une administration exige le registre de Grist.
2. **Une clé de service sur tout Grist.** Écartée : un collègue IA verrait tous les documents de
   l'instance, quels que soient les droits de la personne.
3. **Le serveur MCP communautaire de Grist**, figé et ajouté par adresse. Écartée (arbitrage de
   Félix, commentaire du 4 décembre sur #72) : faute d'entrée de catalogue revue, `classifyTool`
   classe tous ses outils en écriture. Sans Vigilance renforcée, ses écritures passent sans carte ;
   avec elle, chaque lecture en demande une ; et un spécialiste consulté ne lit rien (spec 01). Il
   offre aussi des outils de schéma et de formule, et le bac à sable public aurait besoin d'une
   seconde intégration. Lui écrire une entrée revue suivrait à la main les outils d'un serveur tiers.
4. **Déployer la pile `docker/mcp/` telle quelle.** Écartée : pas de connexion, pas de sauvegarde,
   des versions qui changent à chaque démarrage.
5. **Un serveur MCP pour Docs.** Écartée par
   [#64](https://github.com/wevalue-consulting/escouade/pull/64) : les deux serveurs communautaires
   demandent soit les cookies de session de la personne, soit un jeton partagé ; le serveur officiel
   n'est pas fusionné et demande des portées que ProConnect n'annonce pas.
6. **La clé Grist dans le coffre des clés du déploiement**, saisie à l'écran comme une clé
   `deployment-bearer`. Écartée : la clé et l'hôte viendraient de deux endroits, et une personne qui
   administre l'écran pourrait pointer la clé ailleurs. Comme pour Docs, tout vient de la
   configuration du déploiement.
7. **Refuser de démarrer quand une variable de Grist manque.** Écartée : un déploiement sans Grist
   est normal, et Docs a déjà le comportement inverse, application fermée et phrase qui le dit.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un collègue IA lit un document Grist qu'une personne ne devrait pas voir. | Espace réservé à Escouade ; organisation vérifiée à chaque appel ; règle écrite dans le guide RSSI. Le 7 décembre 2026, Félix demande que le produit l'empêche entre services, et pas seulement qu'il le dise : [#575](https://github.com/wevalue-consulting/escouade/issues/575) et sa spec en décident le moyen. |
| Le compte de service ouvre un document public d'une autre organisation, ou un document partagé directement avec lui. | Organisation vérifiée à chaque appel ; ces deux cas sont dans les tests. |
| Une écriture Grist passe sans carte sur un déploiement sans Vigilance renforcée. | Écritures dans `alwaysAsk`, test avec la vigilance désactivée. |
| Le registre de Grist ne dit pas qui a écrit. | Le registre d'Escouade fait foi : personne, collègue IA, document, validation. |
| Une écriture Grist mal formée par le modèle abîme un tableau. | Carte de validation qui montre toute l'écriture, au plus 20 enregistrements ; sauvegarde ; choix du modèle selon la spec 06. |
| Une formule Grist exécute du code. | Aucun outil de formule ni de schéma ; écriture refusée dans une colonne de formule ; formules dans le gVisor de l'image de Grist, sans `REQUEST`, conteneur sous `runc` durci ; limites de ce gVisor écrites dans le guide RSSI ; `runsc` à jour écarté ([#129](https://github.com/wevalue-consulting/escouade/issues/129), comparaison dans `docs/grist.md`). |
| La clé de service fuit. | Compte de service membre de la seule organisation réservée, avec une date d'expiration ; clé changée selon le guide RSSI ; jamais dans la base ni un journal. |
| Grist ne répond pas, ou répond trop. | Délai de 30 secondes ; lecture du corps bornée ; 100 enregistrements par lecture. |
| Un compte Docs d'une autre personne est rangé sous la personne (poste partagé). | `prompt=login` et comparaison de l'identité rendue. |
| Une mise à jour de Grist casse l'application. | Image figée, mise à jour à la main après essai ; tests contre un faux Grist, comme Docs dans #64. |
| ProConnect ne permet pas la connexion de Docs. | Vérification avant le pilote, repli décrit plus haut. |
| Le jeton d'accès de la personne expire, souvent sous ProConnect. | Textes de refus pour le modèle et pour la personne, et « Reconnecter Docs » ; pas d'erreur muette. |

## Questions ouvertes

1. Grist se connecte-t-il par le même fournisseur d'identité qu'Escouade sur la première instance ?
   Proposition : oui, pour que les Valuers n'aient pas un compte de plus.
2. Les noms des trois variables. Proposition : `LASUITE_GRIST_URL`, `LASUITE_GRIST_API_KEY`,
   `LASUITE_GRIST_ORG`, préfixées comme celles de Docs, pour ne pas se confondre avec les variables
   `GRIST_*` que lit Grist lui-même.

## Terminé quand

- Grist : sur la première instance, un collègue IA livré par le paquet de l'instance lit un tableau de
  l'espace réservé sans demander et le met à jour après une carte de validation, démonstration
  enregistrée.
- Vigilance renforcée désactivée, ajouter ou mettre à jour un enregistrement Grist affiche une carte
  fermée, test à l'appui.
- `reviewedRead` est vrai pour chaque lecture de l'application Grist et faux pour chaque écriture,
  avec la clé de service, et un spécialiste consulté lit un tableau sans demander, test à l'appui.
- Un document d'une autre organisation, un document public d'une autre organisation et un document
  partagé directement avec le compte de service ne sont ni lus ni modifiés, même quand le modèle le
  demande, test à l'appui contre un faux Grist.
- Une variable de Grist absente ou invalide ferme l'application, le serveur démarre, et le refus
  nomme la variable, test à l'appui.
- Une lecture rend au plus 100 enregistrements et dit s'il y en a d'autres ; une écriture de plus de
  20 enregistrements, ou dans une colonne de formule, est refusée avant la carte ; un Grist qui ne
  répond pas en 30 secondes donne le texte de refus prévu, test à l'appui.
- Le registre d'Escouade dit, pour une écriture Grist, la personne, le collègue IA, le document et
  la validation, test à l'appui.
- L'application Grist n'a aucun outil de suppression, de schéma ou de formule, et Docs aucun outil
  de suppression, test à l'appui.
- La composition générique de Grist démarre sans téléchargement, avec une image figée, la connexion
  des personnes et gVisor, vérifiée par un essai écrit dans l'issue ; une restauration de sauvegarde a
  été essayée sur la première instance, et le résultat est écrit dans son issue.
- Pages du guide `docs/guide/administrateurs.md` (brancher Grist) et `docs/guide/rssi.md` (la clé,
  l'espace réservé, la sauvegarde) à jour.
- Docs (pilote) : sur l'environnement d'intégration de ProConnect, une personne connecte Docs, un
  collègue IA crée un document après validation et le retrouve ; un jeton d'accès expiré donne les
  textes de refus prévus et « Reconnecter Docs », et un compte Docs rendu pour une autre personne est
  refusé, test à l'appui.
- Si ProConnect ne le permet pas, le repli est décidé et écrit dans cette spec, et l'objectif Docs
  est retiré du pilote ou reporté au fournisseur d'identité de l'administration.

## Découpage en issues

1. Grist en images figées : composition générique, connexion des personnes, sauvegarde, gVisor sans
   `REQUEST` ; guide RSSI (v1, dépôt `escouade`). Prérequis : aucun.
   [#87](https://github.com/wevalue-consulting/escouade/issues/87), PR #117 fusionnée.
2. Application Grist servie par Escouade : transport `grist`, entrée de catalogue revue avec ses
   écritures toujours soumises, configuration et refus, limites, organisation vérifiée à chaque
   appel, tests contre un faux Grist ; guide administrateurs (v1, dépôt `escouade`, zone sensible :
   nouvel appel sortant). Prérequis : issue 1.
   [#88](https://github.com/wevalue-consulting/escouade/issues/88).
3. Grist sur la première instance : organisation réservée, compte de service et sa clé, application
   activée par un administrateur, restauration essayée (v1, dépôt privé de l'instance). Prérequis :
   issues 1 et 2, et l'instance installée
   ([#19](https://github.com/wevalue-consulting/escouade/issues/19)). Suivie dans le dépôt privé de l'instance.
4. Docs avec ProConnect : vérification, repli, reconnexion quand le jeton d'accès expire, textes de
   refus (pilote administration, dépôt `escouade`). Prérequis : ProConnect
   ([#4](https://github.com/wevalue-consulting/escouade/issues/4)) ; #64 est fusionnée.
   [#99](https://github.com/wevalue-consulting/escouade/issues/99).
