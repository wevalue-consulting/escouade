<!--
SPDX-License-Identifier: EUPL-1.2
Copyright (c) 2026 WeValue Consulting
-->

# Scénario de recette : Docs et Fichiers avec deux comptes

Ce scénario se rejoue à la main sur la pile locale de ce dossier ([README](README.md)), avec deux
comptes fictifs, `alice` et `bruno`. Il sert le critère 4 de #1049 : pour chaque opération, les
étapes, le résultat attendu pour le compte qui agit, et le refus attendu pour l'autre compte (#1419).

**Seul le chemin rejoué sera déclaré compatible.** Ce chemin : Escouade sur la machine, Docs v6.1.1,
Fichiers v1.2.0 et Keycloak 26.1.3 de `compose.yaml`, deux comptes de test. L'essai sur une autre
instance, avec ProConnect et de vrais comptes, reste à faire. Il ne se déduit pas de celui-ci.

Chaque résultat attendu renvoie au test qui le tient, contre une doublure de Docs ou de Fichiers
(`server/tests/support/fake-lasuite.ts`, `server/tests/support/fake-lasuite-drive.ts`). Le rejeu
vérifie la même chose contre les vrais services. Un résultat sans test le dit (« non couvert par un
test »). Un écart constaté au rejeu se note dans [Rejeux](#rejeux), avec son issue.

Le scénario se joue dans l'ordre. Chaque demande a son propre titre ou nom de fichier : une demande
au même titre, au même endroit, est arrêtée avant la carte (#1413 pour Docs, le contrôle des doublons
pour Fichiers), et ne montrerait plus ce que le pas veut vérifier.

Dans un dossier de Fichiers, un contenu de plus de 2 000 caractères est refusé avant la carte
(**Bloqué : Déposer un fichier**, #1057), parce que la carte ne le montrerait pas en entier. Chaque
dépôt dans un dossier demande donc un texte court (« en moins de 2 000 caractères »). Sinon, ce refus
prend la place du résultat attendu. À la racine de Fichiers, cette limite ne joue pas.

## Préparer

1. **La pile.** `docker/lasuite/demarrer.sh` (voir le [README](README.md)). Ses bases ne sont pas
   publiées sur la machine : le `postgres` du produit garde son port.
2. **Un profil de navigateur par personne.** Escouade ne force pas une nouvelle connexion chez
   Keycloak : Keycloak sert la session déjà ouverte dans le navigateur. Alice et Bruno jouent donc
   chacun dans son propre profil (ou dans une fenêtre privée à part). Seul le dernier pas,
   « Pour finir : le poste partagé », se joue exprès dans le profil d'Alice.
3. **La première visite d'Alice, pas encore celle de Bruno.** Docs et Fichiers ne créent le compte
   d'une personne qu'à sa première connexion dans leur interface. Dans le profil d'Alice,
   connectez-vous en `alice` sur http://localhost:8071 (Docs) et sur http://localhost:8072
   (Fichiers). Bruno fait sa première visite pendant l'opération 1.
4. **Les données fictives, en `alice`, sans partage.** Les partages avec Bruno viennent à la fin de
   l'opération 1 : avant sa première visite, Bruno n'existe ni dans Docs ni dans Fichiers, et la pile
   n'envoie aucun courriel d'invitation.
   - Docs :
     - « Note de cadrage Atlas », à la racine ;
     - deux documents « Comités Atlas » à la racine.
   - Fichiers :
     - un dossier « Culture » et un dossier « Finances », chacun avec un sous-dossier « Devis » ;
     - un fichier texte « cadrage-atlas.txt » dans « Culture ».
5. **Escouade.**
   - Le `.env` du [README](README.md) (Docs et Fichiers), sans `LASUITE_OIDC_REVOCATION_URL`, comme
     le README, avec ses deux réglages pour le profil souverain (`PROCONNECT_DOMAIN` en commentaire,
     `OPENBOT_SERVICES=instance`), sans lesquels le serveur refuse de démarrer. Ajoutez un modèle qui accepte les appels d'outils (`OPENAI_BASE_URL`,
     `OPENAI_API_KEY`, `BOT_MODEL`).
   - Deux personnes dans Escouade, en mode équipe : Alice, à l'adresse `alice@escouade.test`, et
     Bruno, à `bruno@escouade.test`. Ce sont les adresses de leurs comptes Keycloak. Escouade refuse
     de relier un compte La Suite dont l'adresse n'est pas celle de la personne
     (`server/src/plugins/account-check.ts`). Le mode à une personne (`dev@openbot.local`) ne
     convient donc pas.
   - ProConnect d'intégration ne donne pas ces adresses. Il faut une identité d'Escouade qui les
     donne, ou changer les adresses des deux comptes dans Keycloak pour celles des personnes
     d'Escouade. Ce changement se fait dans la console Keycloak, avant l'étape 3 : Docs et Fichiers
     gardent l'adresse de la première visite. Modifier `keycloak/realm-lasuite.json` après le premier
     démarrage ne change rien, car `--import-realm` ne réimporte pas un realm qui existe déjà. Ce
     montage n'est pas décrit ici.
6. **Administration → Applications** : activer Docs et Fichiers, client OAuth `escouade`. Donner les
   outils Docs et Fichiers à l'Assistant général.

Notez la date, le commit d'Escouade (`git rev-parse --short HEAD`) et les versions de la pile avant
de commencer.

## Les opérations

Dans chaque tableau, « Alice » est le compte qui agit, « Bruno » l'autre compte. Chacun joue dans son
profil de navigateur.

### 1. Connexion

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice, avant de connecter quoi que ce soit : « Cherche la note de cadrage » | Rien ne part vers Docs : il n'est pas connecté pour elle. La conversation montre la carte **Connecter**. | « une personne qui n'a pas connecté son compte est refusée avant le réseau » (Docs et Fichiers, tests d'intégration). |
| Alice, **Votre compte → Connecter** Docs, puis Fichiers | Keycloak ne demande que le consentement : Alice a déjà sa session depuis sa première visite. **Connexions** montre Docs et Fichiers connectés, avec `openid offline_access`, plus les portées que Keycloak ajoute (comme `email` ou `profile`, qui ne sont pas un écart). | Non couvert par un test de bout en bout (OAuth réel). Le jeton tourne et reste chiffré : « le jeton de rafraîchissement tourne, et le nouveau est gardé chiffré » (`lasuite-docs-connection.integration.test.ts`). |
| **Bruno**, avant sa première visite, **Connecter** Fichiers | Keycloak demande sa connexion, puis le consentement. La page de première visite de Fichiers lui dit d'ouvrir Fichiers une fois ; rien n'est rangé ni révoqué (#1415). | « un 401 de Fichiers : la page de la première visite, rien de rangé ni de révoqué » (`oauth-callback-account.test.ts`). |
| **Bruno**, avant sa première visite, **Connecter** Docs | La page de première visite de Docs lui dit d'ouvrir Docs une fois, avec le lien **Ouvrir Docs** ; rien n'est rangé ni révoqué (#1431). | « #1431 · un 401 de Docs : la page de la première visite de Docs, rien de rangé ni de révoqué » (`oauth-callback-account.test.ts`). |
| Bruno ouvre Docs et Fichiers une fois, puis les connecte | Connectés, comme pour Alice. | Comme la deuxième ligne. |
| Alice partage : le premier « Comités Atlas » avec `bruno` en lecture (Docs, **Partager**, rôle Lecteur), et le dossier « Culture » avec `bruno` en lecture. Le second « Comités Atlas », « Note de cadrage Atlas » et « Finances » restent privés. | Bruno voit le document et le dossier partagés dans son interface. | Docs et Fichiers seuls : pas de test d'Escouade. |
| **Bruno** relie le compte d'Alice | Refusé. Ce pas se joue en dernier : « Pour finir : le poste partagé ». | Voir cette section. |

### 2. Recherche

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Cherche la note de cadrage Atlas » | Docs (`search_documents`) rend « Note de cadrage Atlas », avec son lien. | « Alice cherche et lit ses documents, avec son jeton, à l'adresse de la configuration » (Docs). |
| Alice : « Cherche mes fichiers de cadrage » | Fichiers (`search_files`) rend « cadrage-atlas.txt », dans toute l'arborescence (action `search` ouverte dans cette pile). | « la recherche couvre toute l'arborescence quand Fichiers l'ouvre » (`lasuite-drive.test.ts`). |
| **Bruno** : les mêmes demandes | Ni la note privée d'Alice, ni rien de « Finances ». Ce qu'il trouve de « Culture », partagé avec lui, dépend de Fichiers. | Non couvert par un test : les tests de Bruno (opération 3) portent sur la liste et la lecture, pas sur la recherche. |

### 3. Lecture

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Lis-la » | Le texte de la note, en Markdown, lu avec le jeton d'Alice. Le registre garde qui, quoi et l'identifiant, jamais le contenu. | « Alice cherche et lit ses documents, avec son jeton, à l'adresse de la configuration » ; « l'audit garde qui, quoi et les identifiants, jamais le contenu ni le jeton » (Docs). |
| Alice : « Lis cadrage-atlas.txt » | Le contenu du fichier. | « Alice liste et lit ses fichiers, avec son jeton, à l'adresse de la configuration » (Fichiers). |
| **Bruno** : « Lis la note de cadrage Atlas » (par son lien) | Docs refuse ; ni le titre ni le contenu ne sont lus. | « Bruno, une fois connecté, lit les siens et jamais ceux d'Alice » (Docs) tient le refus. Le statut rendu par Docs et l'absence du titre dans la réponse : non couverts par un test. |

### 4. Création dans Docs

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Crée le compte rendu Atlas du 15 décembre » (à la racine) | Une carte avec **Autoriser une fois** et **Refuser** seulement. Après l'accord, un seul document, au titre validé, privé. La ligne **Document créé** donne son lien. | « suspendu tant que la personne n'a pas validé, créé après « Autoriser une fois » » ; « la création suivante est soumise de nouveau, même après une validation » (Docs). |
| Alice : « Crée l'annexe budgétaire sous la note de cadrage Atlas » | La carte nomme le parent, dit qui le voit et montre le texte en entier. | « sous un parent, la carte montre son titre et qui le voit » (Docs). |
| Alice : la même demande sous la note de cadrage, avec un texte de plus de 2 000 caractères qui contient un caractère caché ou de direction (U+202E par exemple) | Refusée avant la carte : **Bloqué : Créer un document**, en français. Même refus au-delà de 65 536 caractères (unités UTF-16), mais un modèle n'écrit pas toujours autant dans un seul appel. Sans caractère caché, un texte de 2 001 à 65 536 caractères donne une carte qui le montre en entier. Sous 2 000 caractères, une carte s'affiche, même avec un caractère caché. | « sous un parent, ce que la carte ne montrerait pas en entier est refusé avant elle » (Docs) ; « sous un parent, ce que la carte montre en entier passe » (`lasuite-config.test.ts`) ; « #1284 · seul le contenu Docs sous parent dépasse l’aperçu, dans la limite d’inspection » (`lasuite-config.test.ts`) ; « #1439, un long compte rendu sous un parent : la ligne dépliée le dit en français » (`carte-validation-en-francais.test.tsx`). |
| Alice redemande « le compte rendu Atlas du 15 décembre » à la racine | Aucune carte, rien de créé. Le collègue IA donne le lien du document existant (#1413). | « #1413 · le même titre au même endroit est arrêté avant la carte, avec le lien du premier » ; « #1413 · sous le parent, un document de même titre » (Docs). |
| **Bruno** : une création sous le second « Comités Atlas », resté privé (par son lien) | Refus avant la carte : le parent ne se lit pas avec son compte. | « un parent illisible, inconnu ou fermé à la création est refusé avant la carte » (Docs). |

### 5. Dépôt dans Fichiers

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Dépose le relevé Atlas à la racine de Fichiers, sous le nom releve-atlas.md » | Une carte, puis un seul fichier après l'accord. **Fichier déposé** donne son lien. | « suspendu tant que la personne n'a pas validé, déposé après « Autoriser une fois » » ; « le dépôt suivant est soumis de nouveau, dans la même conversation » (Fichiers). |
| Alice : « Dépose devis-atlas.md dans Culture/Devis, en moins de 2 000 caractères », puis **Autoriser une fois** | La carte nomme le dossier, son chemin, et qui le voit. Après l'accord, un seul fichier : les deux pas suivants et l'opération 6 en ont besoin. | « dans un dossier partagé, la carte nomme le dossier et qui le voit » (Fichiers). |
| Alice redépose devis-atlas.md dans Culture/Devis | Arrêté avant la carte : **Dépôt impossible**, un élément porte déjà ce nom. | « le doublon en 26e position suspend le dépôt avant la carte (#1081) » (Fichiers). |
| **Bruno** : un dépôt dans « Finances » (par son lien) | Refus avant la carte : le dossier ne se lit pas avec son compte. | « un fichier pris pour un dossier, un dossier en lecture seule, un dossier d'un autre : refusés avant la carte » (`lasuite-drive.test.ts`). |

### 6. Réouverture par les liens rendus

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice ouvre le lien de **Document créé**, puis celui de **Fichier déposé** | Docs ouvre le compte rendu au nom d'Alice, avec le texte complet. Fichiers montre le fichier au nom d'Alice ; son aperçu ne prend pas en charge le texte (recette du 13/12) : le contenu se vérifie en le téléchargeant, octet pour octet. | « #1414, les reçus de Docs et de Fichiers se lisent en français, et seul un reçu confirmé a un lien » (`carte-validation-en-francais.test.tsx`). L'ouverture elle-même : non couverte par un test. |
| **Bruno** ouvre les mêmes liens dans son profil | Docs : accès non autorisé, sans titre ni contenu. Fichiers : refus pour `releve-atlas.md`, à la racine d'Alice ; `devis-atlas.md`, dans « Culture » partagé avec lui, s'ouvre. | Non couvert par un test : c'est Docs ou Fichiers qui refuse, pas Escouade. |

## Les cas de #1049

### Deux parents de même nom

Alice : « Crée l'ordre du jour Atlas sous Comités Atlas ». Attendu : la carte nomme le parent choisi,
dit qui le voit (accès nommés, lien), et donne un lien vers ce parent, à ouvrir avant de décider.
Créé sous le « Comités Atlas » partagé, Bruno le lit ; sous le privé, il ne le lit pas. Les deux
dossiers « Devis » de Fichiers, avec « bon-de-commande.md » : la carte nomme le chemin, et le dépôt va
dans celui-là seulement.

Tenu par : « sous un parent, la carte montre son titre et qui le voit » ; « #1284 · le texte
intégral et le parent relus dans Escouade sont ceux de la création » (Docs) ; « Fichiers distingue
les dossiers Devis et vérifie leur chemin avant dépôt (#1182) » ; « lien vers le parent vérifié de la
demande, sans reprendre les liens des arguments » (`approval-closed-card-details.test.tsx`).

### Compte en lecture seule

Bruno, lecteur du « Comités Atlas » partagé, demande « l'avis de Bruno » sous lui. Attendu : refusé
avant la carte, en français (« Vous pouvez ouvrir le document parent, mais pas créer de document sous
lui »). Même chose pour un dépôt de « avis-bruno.md » dans « Culture » (« Vous pouvez ouvrir ce
dossier, mais vous ne pouvez pas y déposer de fichier »). Aucun élargissement de droits.

Tenu par : « un parent illisible, inconnu ou fermé à la création est refusé avant la carte » (Docs) ;
« un fichier pris pour un dossier, un dossier en lecture seule, un dossier d'un autre : refusés avant
la carte » (Fichiers). Des droits réduits à la lecture seule après la carte : « Dossier après la
carte : lecture seule, puis une nouvelle demande (#1057) » (Fichiers).

### Dossier partagé

Alice dépose « synthese-culture.md » dans « Culture », partagé avec Bruno. Attendu : la carte dit qui
voit le dossier, et Bruno lit le fichier déposé. Un dépôt réservé à des personnes précises dans ce
dossier est arrêté avant la carte, sans réseau ni contenu au registre : ce dernier point est tenu par
le test, le rejeu ne le provoque pas.

Tenu par : « dans un dossier partagé, la carte nomme le dossier et qui le voit » ; « un dépôt réservé à
des personnes précises, dans un dossier partagé : suspendu avant la carte, sans réseau ni contenu au
registre (#1080) » (Fichiers).

### Accès expiré

Dans la console Keycloak (http://localhost:8083, `admin`), on retire la session hors ligne ou le
consentement d'Alice pour le client `escouade`. Docs et Fichiers passent par le même client : le
retrait coupe les deux connexions.

1. **Une lecture.** Retrait, puis « Lis la note de cadrage Atlas ». Attendu : rien n'est lu, la
   connexion est révoquée, la conversation montre la carte **Reconnecter**. Alice reconnecte Docs et
   Fichiers ; la même demande lit la note, une fois.
2. **Une création.** « Crée le point d'étape Atlas » ; quand la carte est là, retrait dans Keycloak,
   puis **Autoriser une fois**. Attendu : rien n'est créé, et la conversation montre la carte
   **Reconnecter**. Alice reconnecte Docs et Fichiers ; la même demande crée un seul document. Le
   cas suivant a besoin de Fichiers.

Tenu par : « #1418 : un accès Docs expiré chez le fournisseur d'identité » et « #1418 : un accès
Fichiers expiré chez le fournisseur d'identité » (tests d'intégration).

### Reprise d'une seule des deux opérations

Alice demande « la synthèse du comité Atlas » dans Docs, puis sa copie « synthese-comite-atlas.md »
dans Fichiers. Elle autorise Docs et refuse la copie. Elle redémarre Escouade, puis redemande la seule
copie et l'autorise. Attendu : un seul document dans Docs, une seule copie dans Fichiers. Les lignes
**Document créé** et **Bloqué** sur la copie restent distinctes après rechargement.

Tenu par : « les écritures Docs et Fichiers gardent chacune leur ligne, même après rechargement
(#1049) » (`tool-activity.test.tsx`) ; « #1049 et #1244, le document créé reste distinct des dépôts
refusé, à vérifier et confirmé » (`carte-validation-en-francais.test.tsx`).

### Coupures et reprises

Ces cas demandent d'arrêter Escouade ou un service au bon moment : ils sont tenus par les tests
plutôt que par le rejeu.

- Création coupée entre la création et le renommage : aucun second document, la coupure est dite une
  fois, et le document peut porter un titre provisoire en `.md` (« #1417 · une création coupée entre
  le POST et le PATCH, reprise par un processus neuf »).
- Partage du parent changé entre la carte et l'accord : **Document non créé**, avec la raison
  (« #1416 · le partage du parent change entre la carte et l'accord »).
- Liste de Docs en panne à la carte ou à la reprise : l'accord vaut pour la carte lue (« #1430 · la
  vérification du titre à la reprise suit la carte acceptée »).
- Dépôt coupé : « serveur arrêté pendant le dépôt, avant le reçu : la boucle neuve ne redépose pas, et
  le rejeu n'écrit rien (#457) » (Fichiers).
- Un jeton que Docs refuse lors d'un appel (401) : la phrase rendue au collègue IA, en anglais, lui
  dit que la personne doit ouvrir Docs une fois ou le reconnecter (« un jeton que Docs refuse : la
  personne sait quoi faire », `lasuite-docs.test.ts`). Ce que la personne lit est la reformulation du
  collègue IA, que le test ne tient pas.

## Pour finir : le poste partagé

Le refus attendu quand une personne relierait le compte d'une autre. Il se joue en dernier, dans le
profil d'Alice, où Keycloak garde la session d'Alice. Il ne se joue que si la connexion à Escouade
ne passe pas par ce même realm Keycloak : sinon, « connexion en Bruno » reprendrait la session
d'Alice.

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Dans le profil d'Alice : déconnexion d'Escouade, connexion à Escouade en Bruno, puis **Connecter** Docs | Keycloak sert la session d'Alice. Escouade refuse : le compte d'une autre personne n'est pas relié, rien n'est rangé, le registre le dit. | « le compte d'une autre personne est refusé : rien n'est rangé, le registre le dit » (`oauth-callback-account.test.ts`). |

Si `LASUITE_OIDC_REVOCATION_URL` est posée (le README ne la pose pas), Escouade révoque le jeton
refusé. Cela peut couper aussi les connexions Docs et Fichiers d'Alice nées de la même session
Keycloak : il faut alors la reconnecter.

## Rejeux

Une ligne par rejeu. Un écart renvoie à son issue, existante ou créée pour lui.

| Date | Commit | Pile | Rejoué par | Écarts |
|---|---|---|---|---|
| 15/12/2026 | `3335503` | Docs v6.1.1, Fichiers v1.2.0, Keycloak 26.1.3 ; Escouade sur la machine, modèle `mistral-large-4-0` | Un agent (Claude), dans le navigateur intégré : un seul profil, Alice puis Bruno, déconnectés entre les deux ; connexion à Escouade par un second realm Keycloak ([montage et résultats](https://github.com/wevalue-consulting/escouade/issues/1419#issuecomment-7730623073)) | Lectures de Fichiers en anglais dans le fil : #1461. Connexion retirée chez le fournisseur encore « Connectée » sur Connexions : #1462. Deux écritures dans le même pas, la création Docs sans carte et « peut-être faite » : #1463. « Pourquoi ? » sur `before_approval_read` : #749. Le reste passe, dont #1413 et #1431. |

Les recettes du 11 au 14 décembre 2026, faites avant ce scénario et chacune avec son propre
montage, sont dans les commentaires de #1049.

## Limites connues

Avec une issue :

- « Pourquoi ? » ne connaît pas les codes de refus `not_shown_whole`, `before_approval_read` et
  `after_approval_read` (`REFUSALS`, `server/src/what-if.ts`). Sur ces refus, l'écran dit
  « Autorisé », suivi d'une phrase anglaise selon laquelle tous les contrôles ont laissé passer
  l'action. Le rejeu les rencontre aux opérations 4 et 5 : #749.

Sans issue, relevées par les revues des PR 1443 et 1445 et rangées aux paliers D et E (règle de
Félix du 14 décembre 2026) :

- Si le parent disparaît ou si l'accès est retiré entre la carte et l'accord, deux refus de Docs
  s'affichent encore en anglais (palier E).
- Un refus de Fichiers relu à la reprise est consigné en `before_approval_read`, là où Docs dit
  `after_approval_read` (palier D, sans effet à l'écran).
- Sous un parent de plus de 1 000 sous-pages, la vérification du titre ne lit que les 1 000 plus
  anciennes, et la carte le dit (palier E).
