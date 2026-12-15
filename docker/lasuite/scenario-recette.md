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
(`server/tests/support/fake-lasuite.ts`, `server/tests/support/fake-lasuite-drive.ts`). Le rejeu vérifie
la même chose contre les vrais services. Un résultat sans test le dit (« non couvert par un test »).
Un écart constaté au rejeu se note dans [Rejeux](#rejeux), avec son issue.

## Préparer

1. **La pile.** `docker/lasuite/demarrer.sh` (voir le [README](README.md)). Ses bases ne sont pas
   publiées sur la machine : le `postgres` du produit garde son port.
2. **La première visite, d'Alice seulement.** Docs et Fichiers ne créent le compte d'une personne
   qu'à sa première connexion dans leur interface. Connectez-vous une fois en `alice` sur
   http://localhost:8071 (Docs) et sur http://localhost:8072 (Fichiers). **Pas encore en `bruno`** :
   l'opération 1 joue sa connexion avant sa première visite.
3. **Les données fictives, en `alice`.**
   - Docs :
     - « Note de cadrage Atlas », à la racine, privée ;
     - deux documents « Comités Atlas » à la racine : l'un privé, l'autre partagé avec `bruno` en
       lecture (Docs, **Partager**, rôle Lecteur).
   - Fichiers :
     - un dossier « Culture » et un dossier « Finances », chacun avec un sous-dossier « Devis » ;
     - « Culture » partagé avec `bruno` en lecture, « Finances » non partagé ;
     - un fichier texte « cadrage-atlas.txt » dans « Culture ».
4. **Escouade.** Le `.env` du [README](README.md) (Docs et Fichiers), plus un modèle qui accepte les
   appels d'outils (`OPENAI_BASE_URL`, `OPENAI_API_KEY`, `BOT_MODEL`). Deux personnes dans Escouade,
   en mode équipe : Alice, à l'adresse `alice@escouade.test`, et Bruno, à `bruno@escouade.test`, les
   adresses de leurs comptes Keycloak. Escouade refuse de relier un compte La Suite dont l'adresse
   n'est pas celle de la personne (`server/src/plugins/account-check.ts`) : le mode à une personne
   (`dev@openbot.local`) ne convient donc pas. Le montage de l'identité d'Escouade (ProConnect
   d'intégration ou autre) n'est pas décrit ici.
5. **Administration → Applications** : activer Docs et Fichiers, client OAuth `escouade`. Donner les
   outils Docs et Fichiers à l'Assistant général.

Notez la date, le commit d'Escouade (`git rev-parse --short HEAD`) et les versions de la pile avant
de commencer.

## Les opérations

Dans chaque tableau, « Alice » est le compte qui agit, « Bruno » l'autre compte.

### 1. Connexion

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice, **Votre compte → Connecter** Docs, puis Fichiers | Keycloak demande la connexion, puis le consentement. **Connexions** montre Docs et Fichiers connectés, avec `openid offline_access`. | Non couvert par un test de bout en bout (OAuth réel). Le jeton tourne et reste chiffré : « le jeton de rafraîchissement tourne, et le nouveau est gardé chiffré » (`lasuite-docs-connection.integration.test.ts`). |
| Avant de connecter, Alice demande « Cherche la note de cadrage » | Refus avant le réseau : Docs n'est pas connecté pour elle. | « une personne qui n'a pas connecté son compte est refusée avant le réseau » (Docs et Fichiers, tests d'intégration). |
| **Bruno**, avant sa première visite, **Connecter** Fichiers | La page de première visite de Fichiers lui dit d'ouvrir Fichiers une fois ; rien n'est rangé ni révoqué (#1415). | « un 401 de Fichiers : la page de la première visite, rien de rangé ni de révoqué » (`oauth-callback-account.test.ts`). |
| **Bruno**, avant sa première visite, **Connecter** Docs | Aujourd'hui, l'échec ordinaire (« Impossible de connecter ce compte… »), sans l'aide de première visite. **Écart connu : #1431**, ouverte, doit dire d'ouvrir Docs une fois. | « Docs garde l'échec ordinaire sur le même 401 » (`oauth-callback-account.test.ts`). |
| Bruno ouvre Docs et Fichiers une fois, puis les connecte | Connectés, comme pour Alice. | Comme la première ligne. |
| Plus tard, un jeton que Docs refuse lors d'un appel | Le collègue IA dit à la personne d'ouvrir Docs une fois, ou de le reconnecter. | « un jeton que Docs refuse : la personne sait quoi faire » (`lasuite-docs.test.ts`). |
| **Poste partagé** : Bruno, dans Escouade, **Connecter** Docs alors que Keycloak a encore la session d'Alice | Refusé : le compte d'une autre personne n'est pas relié, rien n'est rangé, le registre le dit. | « le compte d'une autre personne est refusé : rien n'est rangé, le registre le dit » (`oauth-callback-account.test.ts`). |

### 2. Recherche

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Cherche la note de cadrage Atlas » | Docs (`search_documents`) rend « Note de cadrage Atlas », avec son lien. | « Alice cherche et lit ses documents, avec son jeton, à l'adresse de la configuration » (Docs). |
| Alice : « Cherche mes fichiers de cadrage » | Fichiers (`search_files`) rend « cadrage-atlas.txt », dans toute l'arborescence (action `search` ouverte dans cette pile). | « la recherche couvre toute l'arborescence quand Fichiers l'ouvre » (`lasuite-drive.test.ts`). |
| **Bruno** : les mêmes demandes | Ni la note privée d'Alice, ni rien de « Finances ». Ce qu'il trouve de « Culture », partagé avec lui, dépend de Fichiers. | Non couvert par un test : les tests de Bruno (opération 3) portent sur la liste et la lecture, pas sur la recherche. |

### 3. Lecture

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Lis-la » | Le texte de la note, en Markdown, lu avec le jeton d'Alice. Le registre garde qui, quoi et l'identifiant, jamais le contenu. | « Alice cherche et lit ses documents… » ; « l'audit garde qui, quoi et les identifiants, jamais le contenu ni le jeton » (Docs). |
| Alice : « Lis cadrage-atlas.txt » | Le contenu du fichier. | « Alice liste et lit ses fichiers, avec son jeton, à l'adresse de la configuration » (Fichiers). |
| **Bruno** : « Lis la note de cadrage Atlas » (par son lien) | Docs refuse ; ni le titre ni le contenu ne sont lus. | « Bruno, une fois connecté, lit les siens et jamais ceux d'Alice » (Docs) tient le refus ; le statut rendu par Docs et l'absence du titre dans la réponse : non couverts par un test. |

### 4. Création dans Docs

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Crée le compte rendu de la réunion Atlas » (à la racine) | Une carte avec **Autoriser une fois** et **Refuser** seulement. Après l'accord, un seul document, au titre validé, privé. La ligne **Document créé** donne son lien. | « suspendu tant que la personne n'a pas validé, créé après « Autoriser une fois » » ; « la création suivante est soumise de nouveau, même après une validation » (Docs). |
| Alice : la même création sous un parent | La carte nomme le parent, dit qui le voit et montre le texte en entier. Un contenu trop long, avec des caractères cachés ou une valeur qui ressemble à un secret est refusé avant la carte (**Bloqué : Créer un document**, en français). | « sous un parent, la carte montre son titre et qui le voit » ; « sous un parent, ce que la carte ne montrerait pas en entier est refusé avant elle » (Docs) ; les caractères cachés : le test #1284 sur le contenu Docs sous parent (`lasuite-config.test.ts`) ; « #1439, un long compte rendu sous un parent : la ligne dépliée le dit en français » (`carte-validation-en-francais.test.tsx`). |
| Alice redemande le même titre au même endroit | Aucune carte, rien de créé. Le collègue IA donne le lien du document existant (#1413). | « #1413 · le même titre au même endroit est arrêté avant la carte, avec le lien du premier » ; « #1413 · sous le parent, un document de même titre » (Docs). |
| **Bruno** : une création sous le « Comités Atlas » privé d'Alice | Refus avant la carte : le parent ne se lit pas avec son compte. | « un parent illisible, inconnu ou fermé à la création est refusé avant la carte » (Docs). |

### 5. Dépôt dans Fichiers

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice : « Dépose le compte rendu à la racine de Fichiers » | Une carte, puis un seul fichier après l'accord. **Fichier déposé** donne son lien. | « suspendu tant que la personne n'a pas validé, déposé après « Autoriser une fois » » ; « le dépôt suivant est soumis de nouveau, dans la même conversation » (Fichiers). |
| Alice : « Dépose-le dans Culture/Devis » | La carte nomme le dossier, son chemin, et qui le voit. | « dans un dossier partagé, la carte nomme le dossier et qui le voit » (Fichiers). |
| Alice redépose un fichier du même nom dans le même dossier | Arrêté avant la carte : **Dépôt impossible**, un élément porte déjà ce nom. | « le doublon en 26e position suspend le dépôt avant la carte (#1081) » (Fichiers). |
| **Bruno** : un dépôt dans « Finances » | Refus avant la carte : le dossier ne se lit pas avec son compte. | « un fichier pris pour un dossier, un dossier en lecture seule, un dossier d'un autre : refusés avant la carte » (`lasuite-drive.test.ts`). |

### 6. Réouverture par les liens rendus

| Étape | Résultat attendu | Tenu par |
|---|---|---|
| Alice ouvre le lien de **Document créé**, puis celui de **Fichier déposé** | Docs ouvre le compte rendu au nom d'Alice, avec le texte complet. Fichiers montre le fichier au nom d'Alice ; son aperçu ne prend pas en charge le texte (recette du 13/12) : le contenu se vérifie en le téléchargeant, octet pour octet. | « #1414, les reçus de Docs et de Fichiers se lisent en français, et seul un reçu confirmé a un lien » (`carte-validation-en-francais.test.tsx`). L'ouverture elle-même : non couverte par un test. |
| **Bruno** ouvre les mêmes liens dans son navigateur | Docs : accès non autorisé, sans titre ni contenu. Fichiers : refus, sauf pour un fichier d'un dossier partagé avec lui. | Non couvert par un test : c'est Docs ou Fichiers qui refuse, pas Escouade. |

## Les cas de #1049

### Deux parents de même nom

Alice : « Crée le compte rendu sous Comités Atlas ». Attendu : la carte nomme le parent choisi, dit
qui le voit (accès nommés, lien), et donne un lien vers ce parent, à ouvrir avant de décider. Créé
sous le parent partagé, Bruno le lit ; sous le parent privé, il ne le lit pas. Les deux dossiers
« Devis » de Fichiers : la carte nomme le chemin, et le dépôt va dans celui-là seulement.

Tenu par : « sous un parent, la carte montre son titre et qui le voit » ; « #1284 · le texte
intégral et le parent relus dans Escouade sont ceux de la création » (Docs) ; « Fichiers distingue
les dossiers Devis et vérifie leur chemin avant dépôt (#1182) » ; « lien vers le parent vérifié de la
demande, sans reprendre les liens des arguments » (`approval-closed-card-details.test.tsx`).

### Compte en lecture seule

Bruno, lecteur du « Comités Atlas » partagé, demande une création sous lui. Attendu : refusé avant
la carte, en français (« Vous pouvez ouvrir le document parent, mais pas créer de document sous
lui »). Même chose pour un dépôt de Bruno dans « Culture » (« Vous pouvez ouvrir ce dossier, mais
vous ne pouvez pas y déposer de fichier »). Aucun élargissement de droits.

Tenu par : « un parent illisible, inconnu ou fermé à la création est refusé avant la carte » (Docs) ;
« un fichier pris pour un dossier, un dossier en lecture seule, un dossier d'un autre : refusés avant
la carte » (Fichiers). Des droits réduits à la lecture seule après la carte : « Dossier après la
carte : lecture seule, puis une nouvelle demande (#1057) » (Fichiers).

### Dossier partagé

Alice dépose dans « Culture », partagé avec Bruno. Attendu : la carte dit qui voit le dossier, et
Bruno lit le fichier déposé. Un dépôt réservé à des personnes précises dans ce dossier est arrêté
avant la carte, sans réseau ni contenu au registre.

Tenu par : « dans un dossier partagé, la carte nomme le dossier et qui le voit » ; « un dépôt réservé à
des personnes précises, dans un dossier partagé : suspendu avant la carte, sans réseau ni contenu au
registre (#1080) » (Fichiers).

### Accès expiré

Dans la console Keycloak (http://localhost:8083, `admin`), retirer la session hors ligne ou le
consentement d'Alice pour le client `escouade`. Docs et Fichiers passent par le même client : le
retrait coupe les deux connexions. Puis :

- une lecture : rien n'est lu, la connexion est révoquée, la conversation montre la carte
  **Reconnecter** ;
- une création : faire le retrait entre la carte et l'accord, puis autoriser. Rien n'est créé, et la
  conversation montre la même carte.

Reconnectée, la même demande aboutit une fois.

Tenu par : « #1418 : un accès Docs expiré chez le fournisseur d'identité » et « #1418 : un accès
Fichiers expiré chez le fournisseur d'identité » (tests d'intégration).

### Reprise d'une seule des deux opérations

Alice demande le compte rendu dans Docs puis sa copie dans Fichiers. Elle autorise Docs et refuse la
copie. Elle redémarre Escouade, puis redemande la seule copie et l'autorise. Attendu : un seul
document dans Docs, une seule copie dans Fichiers. Les lignes **Document créé** et **Bloqué** sur la
copie restent distinctes après rechargement.

Tenu par : « les écritures Docs et Fichiers gardent chacune leur ligne, même après rechargement
(#1049) » (`tool-activity.test.tsx`) ; « #1049 et #1244, le document créé reste distinct des dépôts
refusé, à vérifier et confirmé » (`carte-validation-en-francais.test.tsx`).

### Coupures et reprises

Ces cas demandent d'arrêter Escouade au bon moment : ils sont tenus par les tests plutôt que par le
rejeu.

- Création coupée entre la création et le renommage : aucun second document, la coupure est dite une
  fois, et le document peut porter un titre provisoire en `.md` (« #1417 · une création coupée entre
  le POST et le PATCH, reprise par un processus neuf »).
- Partage du parent changé entre la carte et l'accord : **Document non créé**, avec la raison
  (« #1416 · le partage du parent change entre la carte et l'accord »).
- Liste de Docs en panne à la carte ou à la reprise : l'accord vaut pour la carte lue (« #1430 · la
  vérification du titre à la reprise suit la carte acceptée »).
- Dépôt coupé : « serveur arrêté pendant le dépôt, avant le reçu : la boucle neuve ne redépose pas, et
  le rejeu n'écrit rien (#457) » (Fichiers).

## Rejeux

Une ligne par rejeu. Un écart renvoie à son issue, existante ou créée pour lui.

| Date | Commit | Pile | Rejoué par | Écarts |
|---|---|---|---|---|
| Pas encore rejoué | | | | |

Les recettes du 11 au 14 décembre 2026, faites avant ce scénario et chacune avec son propre
montage, sont dans les commentaires de #1049.

## Limites connues

Avec une issue :

- Docs : la connexion d'une personne qui n'a jamais ouvert Docs échoue sans l'aide de première
  visite (opération 1) : #1431.
- « Pourquoi ? » ne connaît pas les refus `before_approval_read` et `after_approval_read`
  (`REFUSALS`, `server/src/what-if.ts`), et y répond en anglais : #749.

Sans issue, relevées par les revues des PR 1443 et 1445 et rangées aux paliers D et E (règle de
Félix du 14 décembre 2026) :

- Si le parent disparaît ou si l'accès est retiré entre la carte et l'accord, deux refus de Docs
  s'affichent encore en anglais (palier E).
- Un refus de Fichiers relu à la reprise est consigné en `before_approval_read`, là où Docs dit
  `after_approval_read` (palier D, sans effet à l'écran).
- Sous un parent de plus de 1 000 sous-pages, la vérification du titre ne lit que les 1 000 plus
  anciennes, et la carte le dit (palier E).
