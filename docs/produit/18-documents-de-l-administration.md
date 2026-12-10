<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 18 · Produire les documents de l'administration

Statut : proposée, **accord de Félix le 8 décembre 2026**. Écrite le 8 décembre 2026
([#724](https://github.com/wevalue-consulting/escouade/issues/724)), relue le même jour par un agent
qui ne l'avait pas écrite (4 bloquants), et corrigée. Yacine, mainteneur, a retenu le même jour
cette spec, parmi celles qu'une analyse de deux produits comparables a proposées : un collègue IA
rend son travail dans le format de l'administration, et non plus seulement dans la conversation. La
décision a reçu l'**accord de Félix le 8 décembre 2026**. Les références au code sont relues sur
`main` au commit `12d535a`.

Palier proposé : B (l'agent du client et ses cas d'usage). Étape proposée : pilote administration,
sauf l'issue 1, proposée en v1 (question 1). Lot : hors lot.

Trois mots, propres à cette spec :

- **rendre un document** : produire un fichier `.odt`, `.docx`, `.ods`, `.xlsx`, `.csv` ou PDF à
  partir d'un texte ou d'un tableau qu'écrit le collègue IA ;
- **fichier rendu** : le fichier qui en sort. Il s'affiche dans la conversation, sous la réponse ;
- **modèle de document** : la forme de l'administration (en-tête, logo, police, couleur, pied de
  page) que l'exploitant décrit. « Modèle » seul reste le modèle de langage, comme dans le
  glossaire ; l'issue 2 y ajoute « modèle de document », que la carte de dépôt affiche.

## Pourquoi

Les quatre cas d'usage recueillis pour les agents finissent tous par un document : une synthèse ou
un rapport (#576), un projet de délibération (#577), une note d'écarts (#578), une note de
présentation du budget ou un rapport d'orientation (#579). Aujourd'hui, le collègue IA répond dans
la conversation. Il peut aussi, sur carte, créer un document dans Docs en Markdown, ou déposer un
`.md`, un `.txt` ou un `.csv` dans Fichiers (`docs/guide/agents.md:1095-1152`).

L'agent recopie donc à la main, et le guide du projet de délibération explique comment. Il faut
coller dans Word avec « Conserver uniquement le texte », puis, si la réponse porte des marques de
Markdown, redemander une version en paragraphes simples (`docs/guide/projet-deliberation.md:39`).
« Copier » met en effet la réponse dans le presse-papiers en Markdown (#529,
`docs/guide/agents.md:160-166`) : collée dans Word, une liste garde ses tirets et un titre ses
dièses. Pour un tableau, le guide budgétaire fait calculer les écarts dans une copie de travail, sur
le poste de l'agent (`docs/guide/preparation-budgetaire.md:19`).

Recopier coûte du temps à chaque document et fait courir le risque principal de ces cas : un
montant faux, repris dans un document soumis à l'assemblée (#579). Un document d'administration a
aussi sa forme : un en-tête, un logo, une police, des mentions. Rien de cela ne passe par la
conversation.

Escouade lit les formats bureautiques (#571), mais n'en écrit aucun : il n'écrit que du texte et du
CSV. L'ordinateur du collègue IA n'a aucun outil bureautique (`agent-computer/Dockerfile:50-54`).
Les deux produits comparables que l'amont d'OpenBot imitait rendent des fichiers à la personne, et
les gardent avec ce que chaque tâche a produit
([documentation de Grok Bot, fichiers et résultats](https://docs.grok.com/grok-bot/files-and-results),
consultée le 8 décembre 2026 ;
[documentation des dots d'OpenAI, contrôles](https://learn.chatgpt.com/docs/dots/controls),
consultée le 8 décembre 2026). Aucun des deux ne publie la liste des formats qu'il produit.

Les specs 19 (réagir à ce qui arrive, [#725](https://github.com/wevalue-consulting/escouade/issues/725))
et 20 (un travail de fond, [#726](https://github.com/wevalue-consulting/escouade/issues/726)) livrent
leur résultat dans un fichier, depuis un tour sans navigateur : elles comptent sur celle-ci (« Ce
qu'on ajoute », 4).

## Objectifs et non-objectifs

Objectifs :

1. **Coller sans reprise.** « Copier » donne un texte mis en forme : collé dans Word, LibreOffice ou
   Docs, il garde ses titres, ses listes, son gras et ses tableaux.
2. **Un texte rendu en `.odt`, `.docx` ou PDF**, au modèle de document de l'instance.
3. **Un tableau rendu en `.ods` ou `.xlsx`**, chaque valeur avec son type (texte, nombre, montant,
   date), et en `.csv` dans un dialecte dit. Aucune formule n'y vient du contenu.
4. **Le fichier arrive dans la conversation**, sous la réponse, et se télécharge. Il ne part nulle
   part ailleurs sans carte.
5. **Déposer un fichier rendu dans Fichiers**, sur carte : la carte montre ce que le fichier
   contient.
6. **Télécharger un fichier de l'ordinateur du collègue IA depuis l'écran.**
7. **Aucun CSV qui sort d'Escouade ne porte de formule venue du contenu.**
8. **Rien ne sort du déploiement** : ni service de conversion, ni police chargée d'un CDN, ni image
   distante.

Non-objectifs :

- **Modifier un document existant** : reprendre un Word joint avec ses modifications suivies, ou
  remplir le gabarit Word qu'une personne joint (question 13).
- **Les présentations** (`.pptx`, `.odp`) et les images (question 15). Les diagrammes d'une réponse
  se téléchargent déjà en PNG, SVG ou MMD (`app/src/lib/markdown.tsx:486-498`).
- **Le PDF/A, la signature électronique, le parapheur, le publipostage** (question 14 pour le
  PDF/A).
- **Déposer dans OneDrive** : Escouade ne demande à Microsoft que la lecture des fichiers
  (question 12).
- **Docs** : rien ne change. Docs reçoit déjà du Markdown (`server/src/plugins/lasuite-docs.ts:121-122`),
  et un document Docs n'est pas un fichier.
- **Rendre un fichier dans une conversation de groupe** (question 6).
- **Une mise en page libre** : colonnes, zones de texte, images placées. Le rendu suit le texte
  structuré et le modèle de document.
- **Les collègues IA externes** (`remote_ag_ui`, `remote_mastra`) : ils n'appellent pas les outils
  du serveur.

## Ce qui existe déjà

### Les livrables d'aujourd'hui

- **La réponse.** « Copier » écrit le Markdown de la réponse dans le presse-papiers
  (`app/src/components/channels/answer-actions.tsx:99-104`), à dessein (#529) : titres, listes et
  gras gardent leur marquage (`docs/guide/agents.md:160-166`).
- **Un tableau de la réponse** est copié et téléchargé par Streamdown 2.6.0, la bibliothèque qui
  affiche le Markdown. `app/src/lib/markdown.tsx:512-521` n'en donne que les libellés. La copie
  propose Markdown, CSV ou TSV, et écrit en même temps le HTML du tableau (`outerHTML`, avec ses
  classes) par `ClipboardItem`. Le téléchargement donne un CSV ou du Markdown
  (`docs/guide/agents.md:122-126`). Un bloc de code se télécharge tel qu'il est écrit, un bloc `csv`
  compris. Aucun de ces chemins ne neutralise une cellule qui commence par `=`.
- **Le registre**, lui, neutralise son export CSV : une cellule qui commence par `=`, `+`, `-`, `@`,
  une tabulation ou un retour chariot est précédée d'une apostrophe (`toCsvCell`,
  `server/src/audit.ts:1640-1660`).
- **Docs** : `create_document` crée un document à partir d'un titre et d'un contenu en Markdown,
  soumis à la personne à chaque fois, sur une carte fermée
  (`server/src/plugins/lasuite-docs.ts:121-122`, `server/src/plugins/catalogue.ts:1097-1115`).
- **Fichiers** : `upload_file` dépose un `.md`, un `.txt` ou un `.csv` de 1 000 000 octets au plus,
  écrit par le modèle (`server/src/plugins/lasuite-drive.ts:111-129`), soumis à chaque fois. Dans
  un dossier, le fichier est aussitôt visible : la carte doit alors le montrer en entier, sinon il
  n'est pas proposé (`server/src/plugins/catalogue.ts:1154-1171`). Elle montre 2 000 caractères par
  texte et 20 éléments par liste (`server/src/approvals/always-ask.ts:59-85`,
  `server/src/approvals/types.ts:807`).
- **Microsoft 365** ne demande à Microsoft que la lecture des fichiers (`Files.Read.All`,
  `server/src/plugins/catalogue.ts:1032`). Ses écritures sont le brouillon, l'événement et la copie
  d'un fichier sur l'ordinateur du collègue IA (`catalogue.ts:1035-1039`).
- **Les écarts d'un budget** se calculent aujourd'hui par une commande, sur l'ordinateur du collègue
  IA, jamais de tête (`docs/guide/execution-budget.md:9`).

### Lire les documents

Escouade lit les documents Word et OpenDocument et les classeurs Excel et OpenDocument (#571). Il
n'emploie ni bibliothèque ZIP ni bibliothèque de format bureautique : son lecteur ZIP est écrit dans
le dépôt (`server/src/documents/zip-archive.ts:10-20`), et le XML passe par htmlparser2 10.1.0, en
mode XML (`server/src/documents/office-xml.ts:7`, `:27`). Le texte est rendu en Markdown
(`server/src/documents/office-markdown.ts:1-30`). Le lecteur ne lit ni les en-têtes ni les pieds de
page (`office-markdown.ts:21`). **Il n'évalue jamais une formule** : il rend la valeur que le fichier
a enregistrée, ou « valeur non enregistrée » (`office-markdown.ts:1914-1915`, `:3194`). La lecture
tourne dans un processus enfant (`server/src/documents/office-text.ts:173`, `:279`), que #609
isole par le noyau sous Linux (Landlock et seccomp, `server/src/documents/kernel-sandbox.ts`). Une
pièce jointe Office fait 8 Mo au plus
(`shared/attachments.ts:191`).

### L'ordinateur du collègue IA

- Son image n'installe que Chromium et ce dont il a besoin, plus `ca-certificates`, `curl`, `unzip`
  et `xz-utils` (`agent-computer/Dockerfile:50-54`). On en a déjà retiré 340 Mo de navigateur
  inutile (`agent-computer/Dockerfile:46-49`).
- **Le serveur n'a pas de Chromium dans la composition.** `docker-compose.yml:47-49` et `:93-100`
  le construisent depuis `server/Dockerfile` (`oven/bun:1.4.3`), qui n'en porte pas et renvoie
  Chromium à une image à part (`server/Dockerfile:53-54`). `server/package.json` n'a pas Playwright.
  Seule l'image tout-en-un porte Chromium à côté du serveur (`Dockerfile:41-45`, `:114`). La
  composition est pourtant le déploiement qui ferme la sortie réseau des ordinateurs (#550) et qui
  porte le superviseur qu'exige une instance à services (spec 17).
- La composition lance déjà un service de plus depuis l'image de l'ordinateur, sans image de plus :
  le mandataire de sortie (`sortie`, `docker-compose.yml:349-362`).
- Le collègue IA écrit des fichiers dans son espace de travail (`computer_write_file`, 1 000 000
  octets au plus, `agent-computer/src/workspace.ts:101`) et lance des commandes
  (`server/src/computer/schema.ts:23-36`, `server/src/computer/headless-tools.ts:251-253`). Dans
  l'image tout-en-un, il peut installer un paquet par `apt-restreint` (`Dockerfile:241-261`). Mais le
  réseau de l'ordinateur est fermé par défaut (spec 08), et rien n'y garde le modèle de document.
- **Le téléchargement d'un fichier de l'ordinateur** existe côté serveur : `GET
  /:botId/files/download` passe par la passerelle, décidé et inscrit au registre sous
  `computer_download_file` (`server/src/computer/routes.ts:842-868`,
  `server/src/computer/gateway.ts:1554-1576`). Il rend toujours une pièce jointe opaque
  (`shared/file-download.ts:1-8`), jusqu'à 100 Mio (`downloadBytes`,
  `agent-computer/src/workspace.ts:103`, `:320-323`). **Aucun écran ne s'en sert.**

### Les pièces jointes

Une pièce jointe vit dans la table `attachments`, ses octets compris, rattachée à une conversation
et à la personne qui l'a envoyée (`server/src/db/schema/core.ts:558-590`). Elle se lit par
`GET /api/attachments/:id`, réservé aux membres de la conversation
(`server/src/channels/attachments.ts:1582`). Rien ne marque une pièce produite par un collègue IA.
Une conversation de groupe n'en reçoit pas (spec 17, `17-cloisonnement-entre-services.md:610-611`).

### Le partage privé dans un groupe

Chaque ligne d'un collègue IA dans un groupe passe par `shareGate` avant d'être montrée
(`server/src/channels/group.ts:809-874`). Ce contrôle ouvre une carte fermée avant qu'un contenu
privé atteigne d'autres personnes, et refuse ce que la carte ne montrerait pas en entier
(`server/src/proactive/private-share.ts:4-8`, `:33-40`).

### Le paquet de l'instance

Le paquet porte l'identité de l'instance dans `brand.yaml` (`tenant`, `skin`,
`examples/service-public/brand.yaml`, `server/src/tenant-package.ts:654-666`). Il ne porte que des
fichiers de texte (`PackageFiles`, `tenant-package.ts:128-150`). Rien n'y décrit un document.

## Ce qu'on ajoute

### 1. « Copier » garde la mise en forme, sans formule (issue 1)

**La réponse.** « Copier » écrit deux versions dans le presse-papiers : le texte mis en forme (HTML)
et le Markdown d'aujourd'hui. Word, LibreOffice et Docs prennent la première : titres, listes, gras,
italique, tableaux et liens y arrivent mis en forme. Un éditeur de texte prend la seconde. Le HTML
est produit par Escouade à partir du Markdown, avec une liste fermée d'éléments, sans classe, sans
style, sans image. Un lien n'y garde que `https`, `http` ou `mailto`.

**Un tableau de la réponse.** Sa copie (CSV, TSV et HTML) et son téléchargement en CSV passent par
la neutralisation d'Escouade (« Ce qu'on ajoute », 6). Collé dans un tableur, un `=…` venu du
contenu reste du texte. Si Streamdown ne laisse pas agir sur ses boutons de tableau, Escouade les
remplace par les siens, aux mêmes libellés. Le HTML copié est celui d'Escouade, sans les classes de
Streamdown.

**Le navigateur.** `ClipboardItem` n'arrive dans Firefox qu'à la version 127, au-dessus du plancher
de 121 : en dessous, la copie d'aujourd'hui part, et le plancher ne monte pas. L'événement `copy`
est une autre voie, que l'issue peut retenir après lecture de Modern Web Guidance. Le guide du
projet de délibération perd son détour par « Conserver uniquement le texte ».

### 2. Rendre un texte : `.odt` et `.docx` (issue 2)

Un outil du collègue IA, `render_document` (nom proposé), prend un titre, un texte et un format.

**Ce que le texte peut porter.** C'est un Markdown restreint :
- titres de quatre niveaux, paragraphes, gras, italique ;
- listes à puces et numérotées, imbriquées ;
- tableaux avec une ligne d'en-tête, notes de bas de page ;
- liens, écrits `libellé (adresse)` dans le document ;
- un saut de page : une ligne qui ne porte que `\newpage`, entre deux lignes vides. `---` ne sert
  pas : sous une ligne de texte, il en fait un titre, et le modèle s'en sert comme séparateur.

Tout autre marquage est rendu en texte, tel qu'il est écrit.

**Ce que le rendu n'écrit jamais** :
- une macro, un objet incorporé ou lié ;
- un champ (`w:fldSimple`, `w:instrText`, dont `INCLUDEPICTURE` et `DDEAUTO`), une connexion DDE
  (`text:dde-connection`). Seule exception : le numéro de page du pied de page ;
- un modèle attaché (`attachedTemplate`) ;
- une relation vers l'extérieur, hors des liens ;
- un lien autre que `https`, `http` ou `mailto` : ni `file:`, ni chemin réseau Windows ;
- une image distante. Le seul visuel est le logo du modèle de document ;
- un texte masqué, un commentaire, une modification suivie.

**Comment.** Le rendu tourne sur le serveur, dans un processus enfant, comme la lecture, et sous la
même isolation que #609 quand elle sera fusionnée. Il écrit les deux formats lui-même : son propre
ZIP, son XML, sans bibliothèque de format bureautique (question 2). Il est déterministe : le même
texte, le même modèle de document, la même personne et le même collègue IA donnent les mêmes
octets, date de création mise à part.

**Le fichier rendu** devient une pièce jointe de la conversation, marquée comme produite par ce
collègue IA pour cette personne. Elle garde le texte source, que la carte de dépôt montrera
(« Ce qu'on ajoute », 8). Elle s'affiche sous la réponse : nom, format, taille, et **Télécharger**.
Elle suit la conversation : seuls ses membres la lisent, par la même route que les autres pièces
jointes.

**Propriétés du document.** L'auteur est la personne. L'application est le nom du produit
(`product_name`). Une propriété dit quel collègue IA a rédigé le texte (question 8).

**Accessibilité.** Les titres sont de vrais styles de titre, et la ligne d'en-tête d'un tableau se
répète à chaque page. La langue du document est le français, et le logo a un texte de
remplacement. Un document bureautique mis en ligne par une administration doit être accessible
(RGAA, critère 13.3).

**Les limites.** 8 Mo par fichier rendu, comme une pièce jointe Office. 10 fichiers rendus par tour,
et 50 Mo de fichiers rendus par conversation (question 9). Au-delà, l'outil refuse : le collègue IA
reçoit la raison, et la dit à la personne dans sa réponse.

### 3. Le modèle de document de l'instance (issue 2)

L'exploitant décrit le modèle de document dans `brand.yaml`, sous `documents` (clé proposée) :
- le nom de l'administration et, s'il le veut, celui du service ;
- le logo, avec son texte de remplacement ;
- la police : son nom, et ses fichiers pour le PDF ;
- une couleur de titre ;
- le texte de l'en-tête et du pied de page, avec le numéro de page ;
- les marges.

Le même modèle de document donne le `.odt`, le `.docx` et le PDF : il n'y a qu'une source de style.

**Deux fichiers binaires dans le paquet**, ce qui est nouveau : le paquet ne porte aujourd'hui que du
texte.
- Le logo : PNG ou JPEG, 500 Ko au plus.
- La police : TTF ou OTF, 2 Mo au plus par fichier, quatre fichiers au plus (normal, gras,
  italique, gras italique).

Le serveur vérifie au démarrage leur format (par leur signature, pas par leur extension) et leur
taille. Un fichier invalide l'empêche de démarrer, en nommant la clé. Les fichiers sont dans le
paquet, donc dans le déploiement : aucune police n'est chargée d'ailleurs.

**Sans modèle de document**, le rendu prend un style sobre, sans logo, en Liberation Sans 2.x,
sous licence SIL OFL, qu'il intègre au PDF. La version 1.x est sous GPL avec une exception pour les
polices : l'issue 4 vérifie quel paquet d'Ubuntu 24.04 porte la 2.x (`fonts-liberation2` ou
`fonts-liberation`), l'installe explicitement dans l'image du service de rendu, et le service
vérifie sa présence à son démarrage. Le `.odt` et le `.docx` la déclarent avec sa famille
générique, sans empattement : un poste qui ne l'a pas en prend une voisine.

La police Marianne est réservée aux services de l'État : l'exploitant ne la fournit que s'il y a
droit. Un modèle de document par service vient plus tard (question 16).

### 4. Qui rend, et où va le fichier (issues 2 et 3)

**Un outil intégré.** `render_document` et `render_spreadsheet` sont des outils d'Escouade, pas une
application. Ils sont offerts à tout collègue IA intégré, ouverts par défaut. L'administrateur les
coupe pour toute l'instance ou pour un rôle par une capacité, « Rendre des documents »
(`renderDocuments`, nom proposé), à côté des autres (`server/src/admin/capabilities.ts`). Pas pour
un groupe : la ligne d'un groupe ne peut qu'élargir, et une valeur fausse n'y change rien
(`capabilities.ts:12-13`). Un groupe peut donc rendre l'outil à ses membres quand l'instance l'a
coupé. Les outils ne passent pas par la porte des validations : ils n'entrent pas dans le vocabulaire
des règles d'action (`server/src/approvals/rule-vocabulary.ts:1-21`), et ne touchent pas
`server/src/approvals/`.

**Aucune carte**, même avec « Vigilance renforcée », et aucune règle d'action ne les vise : rendre
un fichier ne change rien hors de la conversation de la personne, comme une réponse (question 7).
Les guides qui décrivent la Vigilance renforcée et les règles d'action le disent. Le registre
inscrit chaque rendu : collègue IA, personne, format, nom, taille et empreinte SHA-256, jamais le
contenu.

**Où.**
- **Une conversation avec une seule personne** : le fichier y va, pour elle. C'est le cas d'une
  conversation privée avec un collègue IA publié par un autre.
- **Une conversation de groupe** : l'outil refuse (question 6). Le collègue IA reçoit la raison, et
  dit dans le groupe qu'il ne peut pas y rendre de fichier.
- **Une consultation** : le spécialiste consulté ne reçoit pas ces outils, règle que pose l'issue 2.
  Il rend une réponse au collègue IA qui l'a consulté, pas un livrable à la personne. Le collègue IA
  de la conversation rend, à partir de cette réponse.
- **Un tour sans navigateur** (tâche programmée, déclencheur de la spec 19, travail de fond de la
  spec 20) : le fichier va dans la conversation où le tour publie sa réponse, pour la personne au nom
  de qui le tour tourne. Si cette conversation est un groupe, la règle du groupe vaut. La spec 21
  ([#727](https://github.com/wevalue-consulting/escouade/issues/727)) prévient la personne.

### 5. Rendre un tableau : `.ods`, `.xlsx` et `.csv` (issue 3)

Un outil, `render_spreadsheet` (nom proposé), prend un nom de fichier, un format et des feuilles.
Chaque feuille a un nom, des colonnes typées et des lignes. Les types sont texte, nombre, montant
en euros, pourcentage et date. Un nombre, un montant ou un pourcentage s'écrit comme un nombre,
négatif compris ; une date, comme une date, au format français.

**Aucune formule ne vient du contenu.** Une valeur de texte est toujours écrite comme du texte,
jamais comme une formule. La neutralisation du CSV ne vise que le texte (« Ce qu'on ajoute », 6).

**Des calculs que la personne voit.** Le collègue IA peut demander, d'une liste fermée (question 5) :
- la somme, la moyenne, le minimum, le maximum ou le nombre de valeurs d'une plage de colonne ;
- l'écart entre deux cellules ;
- le taux d'évolution entre deux cellules.

Le rendu écrit la formule lui-même, sur des cellules de la même feuille. **Il calcule aussi la
valeur et l'enregistre avec la formule.** Certains tableurs et aperçus ne recalculent pas à
l'ouverture, et le lecteur d'Escouade lit la valeur enregistrée : sans elle, ils montreraient
« valeur non enregistrée ». Le tableur qui recalcule retrouve la même valeur ; la personne lit la
formule dans la cellule.

**L'arrondi enregistré.** La somme, l'écart, le minimum, le maximum et le nombre sont exacts : les
montants sont comptés en centimes. La moyenne et le taux n'ont pas de valeur décimale exacte : la
valeur enregistrée est arrondie à 15 chiffres significatifs, la précision d'un tableur, et l'écran
en montre deux décimales pour un montant, une pour un pourcentage. Le test compare à ce calcul.

**Un taux sur un dénominateur nul.** La cellule porte une formule qui le dit, comme le guide
budgétaire (`docs/guide/preparation-budgetaire.md:19`) : si le dénominateur est nul, « non
calculable », sinon le taux (fonction `SI` du tableur). La valeur enregistrée est ce texte ; le
tableur la recalcule si le dénominateur change.

**Le `.csv`** n'a pas de types. Son dialecte est celui d'un tableur français :
- UTF-8 avec marque d'ordre des octets, fins de ligne CRLF ;
- séparateur `;`, virgule décimale, aucun séparateur de milliers ;
- montants sans symbole, dates `JJ/MM/AAAA` ;
- une feuille par fichier : le collègue IA nomme celle qu'il veut.

Une formule de la liste y devient sa valeur calculée : un CSV ne porte pas de formule.

Le fichier rendu suit le même chemin que le texte : pièce jointe, registre, aucune carte, mêmes
limites, 100 000 cellules au plus par classeur.

### 6. Aucun CSV qui sort d'Escouade ne porte de formule (issues 1 et 3)

L'issue 1 déplace la neutralisation de `toCsvCell` dans `shared/`, pour le serveur et le
navigateur. Elle vise une cellule de texte qui commence par `=`, `+`, `-`, `@`, une tabulation ou un
retour chariot : l'apostrophe la précède.

**Un compromis pour les CSV non typés.** Seul le CSV que rend `render_spreadsheet` connaît le type
de ses colonnes. Pour les autres, une cellule qui se lit en entier comme un nombre (`-12,5`,
`+3`) n'est pas touchée ; tout le reste qui commence par l'un de ces signes l'est. Un numéro de
téléphone `+33 …` gagne donc une apostrophe : c'est le prix de la règle.

Elle s'applique :
- au CSV rendu (issue 3) ;
- à la copie d'un tableau de la réponse en CSV ou en TSV, et à son téléchargement (issue 1) ;
- au téléchargement d'un bloc de code `csv` ou `tsv` (issue 1) ;
- au `.csv` déposé dans Fichiers (issue 3). Elle change alors le texte écrit par le modèle : la
  carte montre le texte neutralisé, celui qui part. Elle se fait donc avant la carte, dans
  `readBeforeApproval` (`server/src/plugins/lasuite-drive.ts:704`), qui prépare déjà le nom montré
  sur la carte, hors de `server/src/approvals/`. Le dépôt la refait, comme il refait le nom : elle
  est idempotente, et le texte déposé est celui de la carte ;
- à l'export du registre, qui l'appelle sans l'exception des nombres : son export ne change pas.

### 7. Le PDF (issue 4)

Le PDF d'un texte est imprimé par un **service de rendu**, lancé depuis l'image de l'ordinateur du
collègue IA, qui porte déjà Chromium et Playwright (question 3). La composition le lance comme elle
lance `sortie` : une commande de plus, pas d'image de plus. L'image reçoit le code du service et la
police par défaut : l'issue 4 touche `agent-computer/Dockerfile`, que la tâche de la CI qui construit
cette image vérifie.

- **Aucun réseau.** Le service est sur son propre réseau, qu'il ne partage qu'avec le serveur. Ce
  réseau reprend les réglages du réseau `ordinateurs` (`docker-compose.yml:674-692`) : `internal`,
  IPv6 coupée, passerelles IPv4 et IPv6 isolées. `internal` seul laisserait l'hôte joignable par la
  passerelle (mesuré, et écrit au même endroit). Le service ne joint ni l'extérieur, ni l'hôte, ni
  les ordinateurs, ni la base.
- **Aucun secret.** Le service ne reçoit que le texte, le modèle de document et ses fichiers.
  Chromium est lancé avec un environnement vide.
- **Un conteneur durci**, comme `sortie` (`docker-compose.yml:374-381`) : utilisateur non root,
  système de fichiers en lecture seule avec un `/tmp` en mémoire, aucune capacité du noyau,
  `no-new-privileges`. L'issue dit si Chromium y garde son bac à sable, que le poste règle déjà
  (`agent-computer/src/profiles.ts:181`).
- **Une adresse qui ne vient que de la configuration** (`RENDU_URL`, nom proposé). Le document
  entier y part : le guide de l'administrateur dit qu'elle doit rester sur ce réseau interne.
- **Une page fermée.** La page est le HTML qu'Escouade construit à partir du texte et du modèle de
  document. JavaScript est coupé, et toute requête de la page est refusée : la police et le logo
  sont servis depuis la mémoire.
- **Un PDF accessible.** Il est balisé, avec des signets pour les titres, pour rester lisible par un
  lecteur d'écran.
- **La charge.** Un rendu à la fois par service, avec une file d'attente et un délai. Une file pleine
  ou un délai dépassé : l'outil refuse, et le collègue IA le dit.

**Pas de PDF dans l'image tout-en-un.** Le service de rendu n'y est pas lancé, et `render_document`
n'y offre pas le PDF. Ses garanties n'y tiendraient pas : le serveur, l'ordinateur et son terminal y
partagent un même espace réseau (`docs/deployment.md:38-39`), et le poste y est lancé avec
l'environnement du conteneur (`docker/s6/s6-rc.d/computer/run:1`, `:13-14`). C'est la raison pour
laquelle on écarte l'impression sur l'ordinateur du collègue IA. L'isoler là demanderait un
utilisateur à part, un lancement sans cet environnement et un second test d'isolement, pour une
image qui sert à l'essai et ne ferme déjà pas le réseau du terminal. Une instance de client tourne
dans la composition, qui ferme la sortie des ordinateurs (#550) et porte le superviseur qu'exige une
instance à services (spec 17). Le `.odt` et le `.docx` restent offerts partout.

Sans service de rendu configuré, dans l'image tout-en-un comme dans une composition qui ne le lance
pas, `render_document` n'offre pas le PDF, et le guide de l'administrateur dit comment l'ajouter à
la composition.

### 8. Déposer un fichier rendu dans Fichiers (issue 5)

`upload_file` accepte aussi un fichier rendu, **désigné par son identifiant** : jamais des octets
écrits par le modèle. Formats acceptés : `.odt`, `.docx`, `.ods`, `.xlsx` et PDF, en plus des trois
d'aujourd'hui. Ce qu'on dépose est donc exactement ce qui a été rendu. Le plafond reste celui
d'aujourd'hui, 1 000 000 octets (`server/src/plugins/lasuite-drive.ts:115`) : un fichier rendu plus
gros se télécharge, et ne se dépose pas.

**La carte** montre le nom, le format, le modèle de document et le texte source. Celui d'un
tableau est montré **comme un texte** (ses lignes, séparées par `;`), et non comme une liste : la
carte n'en montrerait que 20 éléments. Le fichier est une fonction de cette source et du modèle de
document : ce que la personne lit, c'est ce qui part.

**Dans un dossier**, la règle d'aujourd'hui vaut pour la source : elle tient en entier sur la carte,
2 000 caractères, sinon le dépôt n'est pas proposé dans un dossier (question 10). Il l'est au
premier niveau. La carte reste fermée : « Autoriser une fois » et « Refuser ».

L'issue vérifie que Fichiers admet ces extensions dans sa configuration par défaut. Sinon, le guide
de l'administrateur dit quoi régler.

### 9. Les fichiers de l'ordinateur du collègue IA, à l'écran (issue 6)

Le panneau de l'ordinateur liste les fichiers de son espace de travail, avec **Télécharger**. Il se
sert des routes existantes, décidées et inscrites au registre (`computer_list_files`,
`computer_download_file`), avec leur plafond de 100 Mio.

**Quel ordinateur.** Les trois sortes de la spec 17 (« E. L'ordinateur du collègue IA ») :
- l'ordinateur d'une personne, par le superviseur : la liste et le téléchargement lui sont offerts ;
- l'ordinateur d'un collègue IA « Isolé » : seulement à qui voit déjà son écran (`canUseComputer`,
  `server/src/agents/computer-access.ts:19`). Sur une instance à services, seulement à son
  propriétaire. Les membres d'une publication y travaillent chacun sur son propre ordinateur, que
  le résolveur leur donne (`computer-access.ts:13-16`, `:25-34`, #605) : le panneau d'un membre
  liste les fichiers de cet ordinateur-là, jamais ceux de l'ordinateur isolé ;
- l'ordinateur partagé : seulement sur une instance sans services, à qui voit déjà son écran.

**Un fichier non vérifié.** Un fichier de l'espace de travail peut venir du web, ou avoir été écrit
par un collègue IA sous l'influence d'un contenu extérieur : un `.docm` à macro, par exemple. La
ligne du fichier le dit : « Fichier de l'ordinateur du collègue IA, non vérifié ».

### 10. Les guides

- `docs/guide/agents.md` : « Copier », les fichiers rendus, le PDF, le dépôt d'un fichier rendu dans
  Fichiers, les fichiers de l'ordinateur. Les guides des cas d'usage (`projet-deliberation.md`,
  `preparation-budgetaire.md`) perdent leurs détours.
- `docs/guide/administrateurs.md` : le modèle de document dans `brand.yaml`, les polices et leur
  licence, la capacité « Rendre des documents » (coupée pour l'instance ou un rôle, rendue par un
  groupe), les limites, le service de rendu et son adresse, l'absence du PDF dans l'image
  tout-en-un. Les sections sur la Vigilance renforcée et les règles d'action disent que les outils
  de rendu n'ont pas de carte et qu'aucune règle ne les vise.
- `docs/guide/rssi.md` : un rendu sans réseau ni secret, ce que le rendu n'écrit jamais, la
  neutralisation des CSV.

## Autres voies écartées

- **LibreOffice, pour tout convertir.** Dans un service à part, il donnerait le PDF/A et une fidélité
  parfaite au `.odt`. Mais c'est une nouvelle image de plusieurs centaines de mégaoctets à
  construire, publier et suivre en sécurité. Le service de rendu proposé ne coûte aucune image : il
  reprend celle de l'ordinateur. LibreOffice reste la voie des modèles bureautiques complets et du
  PDF/A (questions 13 et 14).
- **Chromium dans l'image du serveur.** Plusieurs centaines de mégaoctets de plus dans l'image qui
  tourne en plusieurs exemplaires, et un navigateur dans le processus qui tient les secrets.
- **Imprimer sur l'ordinateur du collègue IA.** Il n'existe que si l'instance a des ordinateurs, et
  son réseau et son environnement sont ceux où le collègue IA exécute ce qu'on lui demande.
- **Le service de rendu dans l'image tout-en-un** (« Ce qu'on ajoute », 7). Pour la même raison :
  le serveur, l'ordinateur et son terminal y partagent un espace réseau, et le poste y reçoit
  l'environnement du conteneur.
- **Laisser le collègue IA installer un outil sur son ordinateur** (`apt-restreint`). Le réseau de
  l'ordinateur est fermé par défaut. Il faudrait refaire l'installation sur chaque ordinateur
  neuf, et rien n'y garderait le modèle de document ni l'interdit des formules.
- **Un service de conversion en ligne** : le document entier sortirait du déploiement.
- **Passer par Docs** : créer dans Docs, puis exporter depuis Docs. Docs n'est branché que sur
  certaines instances, il n'a pas de tableur, et il ne porte pas le modèle de document.
- **Passer par Grist pour les tableaux** (spec 05). Grist calcule et se partage, et il est déjà
  cloisonné par service (#626, `server/src/plugins/grist.ts:35-37`). Mais chaque écriture y demande
  une carte, et l'agent veut un fichier à joindre à un dossier.
- **Imprimer la réponse depuis le navigateur de la personne.** Le résultat dépend du navigateur, et
  il n'a pas le modèle de document. Le fichier n'existe pas dans Escouade, et ne peut donc pas être
  déposé.
- **Une bibliothèque de format bureautique** (question 2). Le lecteur n'en emploie pas, pour ne lire
  que ce qu'on a décidé ; le rendu suit la même règle, pour n'écrire que ce qu'on a décidé.

## Risques et mesures

| Risque | Mesure |
|---|---|
| **Un contenu privé qui atteint un groupe** par un fichier, hors du contrôle du partage privé. | Aucun rendu dans un groupe (« Ce qu'on ajoute », 4 ; question 6). |
| **Une formule venue du contenu.** Un texte lu sur une page ou dans un courriel arrive dans un tableau, et la formule s'exécute à l'ouverture. | Aucune valeur n'est écrite comme formule. Tout CSV qui sort d'Escouade est neutralisé, la copie d'un tableau aussi (« Ce qu'on ajoute », 6). Les seules formules sont celles de la liste, construites par le rendu. Un banc de mutants vérifie la neutralisation. |
| **Un document qui fait sortir des données à son ouverture** : champ, connexion DDE, modèle attaché, liaison externe, image distante, lien trompeur. | La liste de ce que le rendu n'écrit jamais (« Ce qu'on ajoute », 2), vérifiée par un test sur chaque format rendu. Un lien montre son adresse et ne vise que `https`, `http` ou `mailto`. |
| **Un fichier qui part sans que la personne l'ait lu.** | Le dépôt désigne un fichier rendu par son identifiant. La carte montre la source comme un texte, en entier dans un dossier (« Ce qu'on ajoute », 8). |
| **Un chiffre faux** repris tel quel. | Le rendu ne calcule que les formules de la liste, et un test compare chaque valeur enregistrée au calcul attendu. La formule reste visible, et le tableur la recalcule. Les guides des cas d'usage gardent la relecture. |
| **Le service de rendu** comme porte vers l'extérieur. | Un réseau à lui et au serveur, aux réglages du réseau `ordinateurs`, un conteneur durci, un environnement vide, toute requête de la page refusée, une adresse qui ne vient que de la configuration. Pas de PDF dans l'image tout-en-un, où ces garanties ne tiennent pas. L'issue 4 est une zone sensible. |
| **La charge du PDF.** | Un rendu à la fois par service, une file, un délai, les limites de la question 9. |
| **Un fichier de l'ordinateur piégé**, téléchargé de confiance. | La ligne du fichier dit qu'il n'est pas vérifié (« Ce qu'on ajoute », 9). |
| **Un texte rédigé par un collègue IA, pris pour celui d'un agent.** | Une propriété du document le dit toujours ; une mention visible, au choix de l'exploitant (question 8). |
| **La place en base** : les fichiers rendus sont des pièces jointes. | 8 Mo par fichier, 10 par tour, 50 Mo par conversation. Leur durée de conservation suit celle des conversations. |
| **Le cloisonnement** (spec 17). | Le modèle de document ne porte aucune donnée. Le fichier rendu suit les droits de sa conversation. Le téléchargement depuis l'ordinateur suit les règles des trois sortes d'ordinateur. |
| **Le presse-papiers** selon le navigateur. | Repli sur la copie d'aujourd'hui (« Ce qu'on ajoute », 1). Le plancher des navigateurs ne monte pas. |

## Questions ouvertes

### Tranchée

- **La fonction, son palier et son étape.** Yacine, mainteneur, le 8 décembre 2026 : palier B,
  pilote administration. Avec l'accord de Félix le 8 décembre 2026.

### Proposées

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans #724. Félix a donné
son accord à la spec le 8 décembre 2026, sans trancher ces questions une par une.

1. **L'étape de l'issue 1** (« Copier »). Proposition : v1. Elle est petite et sert à chaque
   réponse collée dans un document, sur la première instance comme chez le premier client.
2. **Écrire les formats soi-même ou par une bibliothèque.** Proposition : soi-même, comme la
   lecture (#571) : son ZIP, son XML, aucune bibliothèque de format bureautique. L'issue peut
   retenir une bibliothèque épinglée, si elle tient les mêmes interdits et le dit dans la PR.
3. **Le PDF.** Proposition : un service de rendu lancé depuis l'image de l'ordinateur, dans la
   composition seulement, sur un réseau à lui et au serveur (« Ce qu'on ajoute », 7). Pas de PDF
   dans l'image tout-en-un. Écartés : Chromium dans l'image du serveur (taille, secrets),
   LibreOffice (une image de plus), une bibliothèque qui ne balise pas le PDF (accessibilité), le
   service de rendu dans l'image tout-en-un (ses garanties n'y tiennent pas).
4. **Le modèle de document.** Proposition : un par instance, décrit dans `brand.yaml` (« Ce qu'on
   ajoute », 3), avec deux sortes de fichiers binaires, le logo et la police.
5. **Les formules d'un tableau.** Proposition : la liste du « Ce qu'on ajoute », 5 (somme, moyenne,
   minimum, maximum, nombre, écart, taux), sur la même feuille. Le rendu les construit à la demande
   du collègue IA, calcule leur valeur et l'enregistre ; aucune n'est lue dans une valeur.
6. **Une conversation de groupe.** Proposition : pas de rendu dans un groupe. Plus tard, le texte
   source pourrait passer le même contrôle que la ligne du collègue IA (`shareGate`), avec sa carte
   fermée et son refus de ce qu'elle ne montrerait pas en entier.
7. **Une carte pour rendre un fichier.** Proposition : non, même avec « Vigilance renforcée ». Le
   fichier reste dans la conversation de la personne, comme une réponse. Le dépôt, lui, a sa carte.
8. **Dire qu'un collègue IA a rédigé le texte.** Proposition : toujours dans les propriétés du
   document. Une mention visible en pied de page, que l'exploitant active dans le modèle de document,
   coupée par défaut : l'agent relit et signe ce qu'il reprend.
9. **Les limites.** Proposition : 8 Mo par fichier rendu, comme une pièce jointe Office ; 100 000
   cellules par classeur ; 10 fichiers rendus par tour ; 50 Mo de fichiers rendus par conversation.
10. **Un fichier rendu déposé dans un dossier.** Proposition : la règle d'aujourd'hui, appliquée à la
    source montrée comme un texte. Elle tient en entier sur la carte, ou le dépôt n'est pas proposé
    dans un dossier ; il l'est au premier niveau.
11. **La police par défaut.** Proposition : Liberation Sans 2.x (SIL OFL), intégrée au PDF,
    installée explicitement dans l'image du service de rendu.

### Plus tard

12. **Déposer dans OneDrive.** Il faudrait demander à Microsoft l'écriture des fichiers
    (`Files.ReadWrite`), donc le consentement de l'administrateur et une reconnexion de chaque
    personne. À reprendre si le premier client travaille dans OneDrive.
13. **Les modèles bureautiques complets.** Remplir un `.odt` ou un `.docx` fourni par l'exploitant,
    ou le gabarit Word qu'une personne joint. Il faut un moteur de conversion, à l'écart du
    réseau.
14. **Le PDF/A**, pour l'archivage. Même moteur.
15. **Les présentations et les images.** Proposition : hors de cette spec.
16. **Un modèle de document par service** (spec 17). Proposition : hors de cette spec.

## Terminé quand

- **Issue 1, « Copier » et les CSV du navigateur.** Chaque point est vérifié par un test :
  - le presse-papiers reçoit le HTML et le Markdown d'une réponse avec titres, listes, gras, tableau
    et lien (test de composant) ;
  - le HTML ne porte que les éléments de la liste, sans classe, et un lien `file:` ou `javascript:`
    n'y est pas un lien ;
  - sans `ClipboardItem`, la copie d'aujourd'hui part ;
  - la copie d'un tableau en CSV et en TSV, son HTML et son téléchargement en CSV gardent `=1+1` en
    texte, et `-12,5` en nombre ;
  - le téléchargement d'un bloc `csv` est neutralisé.

  Une démonstration colle la réponse dans Word et dans LibreOffice, et le tableau dans un tableur,
  consignée dans la PR. Le guide de l'agent et celui du projet de délibération sont à jour.
- **Issue 2, texte et modèle de document.** Chaque point est vérifié par un test :
  - un texte de chaque marquage admis donne un `.odt` et un `.docx`. Le lecteur d'Escouade (#571)
    les relit avec les mêmes titres, listes, tableaux et notes ;
  - l'en-tête, le pied de page, le logo et la police du modèle de document sont dans le XML du
    fichier, lu par le test (le lecteur ne lit pas en-têtes et pieds de page) ;
  - les titres portent des styles de titre, la ligne d'en-tête d'un tableau se répète, la langue est
    le français, le logo a son texte de remplacement ;
  - les propriétés nomment la personne, le produit et le collègue IA ;
  - aucun fichier rendu ne porte de macro, d'objet, de champ (hors numéro de page), de connexion DDE,
    de modèle attaché, de relation externe hors des liens, de lien hors `https`, `http` et `mailto`,
    d'image distante, de texte masqué ni de commentaire ;
  - un modèle de document invalide, ou un logo ou une police de mauvais format ou trop gros,
    empêche le serveur de démarrer, en nommant la clé ; sans modèle de document, le style sobre ;
  - deux rendus du même texte, pour la même personne et le même collègue IA, donnent les mêmes
    octets, date mise à part ;
  - le fichier rendu est une pièce jointe que seuls les membres de la conversation lisent ;
  - dans un groupe et dans une consultation, l'outil refuse ; dans une tâche programmée, le fichier
    va dans la conversation où elle publie ;
  - la capacité coupée pour l'instance ou pour un rôle retire l'outil, et une ligne de groupe le
    rend ;
  - le registre inscrit le rendu, sans le contenu ;
  - les limites de la question 9.

  Une démonstration ouvre les deux formats dans Word et dans LibreOffice, consignée dans la PR. Les
  guides de l'agent et de l'administrateur sont à jour.
- **Issue 3, tableau.** Chaque point est vérifié par un test :
  - chaque type de colonne s'écrit avec son type, un montant négatif comme un nombre ;
  - une valeur de texte qui commence par `=`, `+`, `-`, `@`, une tabulation ou un retour chariot
    reste du texte dans les trois formats ;
  - le CSV suit son dialecte (marque d'ordre des octets, `;`, virgule décimale, dates) ;
  - chaque formule de la liste est écrite avec sa valeur, égale au calcul attendu, et le lecteur
    d'Escouade relit la valeur et la formule ; dans le CSV, la valeur seule ;
  - un taux sur un dénominateur nul porte sa formule `SI` et la valeur « non calculable » ; une
    moyenne et un taux enregistrent leur valeur arrondie à 15 chiffres significatifs ;
  - une formule hors de la liste est refusée ;
  - aucune liaison externe (`externalLinks/`, `connections.xml`, `table:table-source`,
    `table:dde-link`) n'est écrite ;
  - le `.csv` déposé dans Fichiers est neutralisé, et la carte montre le texte neutralisé ;
  - au-delà de 100 000 cellules, un refus.

  Un banc de mutants couvre la neutralisation. Une démonstration ouvre les trois formats dans un
  tableur, consignée dans la PR. Les guides de l'agent, de la préparation budgétaire et du RSSI sont
  à jour.
- **Issue 4, PDF.** Chaque point est vérifié par un test :
  - un texte rendu en PDF porte le modèle de document, des signets et des balises (le test relit le
    PDF) ;
  - pendant le rendu, aucune requête de la page n'aboutit ;
  - le service n'a que son réseau avec le serveur, `internal`, IPv6 coupée et passerelles isolées,
    et le conteneur est durci comme `sortie` (test de la composition) ;
  - Chromium est lancé sans aucune variable d'environnement du serveur ;
  - dans l'image tout-en-un, le PDF n'est pas offert ;
  - la police par défaut est présente au démarrage du service ;
  - une file pleine et un délai dépassé donnent chacun un refus ;
  - sans service de rendu, le PDF n'est pas offert.

  Une démonstration ouvre le PDF dans un lecteur de PDF et avec un lecteur d'écran, consignée dans
  la PR. Les guides de l'agent, de l'administrateur et du RSSI sont à jour.
- **Issue 5, dépôt dans Fichiers.** Chaque point est vérifié par un test :
  - `upload_file` dépose un fichier rendu désigné par son identifiant, et refuse des octets écrits
    par le modèle dans un format bureautique ;
  - la carte montre le nom, le format, le modèle de document et la source, un tableau comme un
    texte ;
  - dans un dossier, une source trop longue pour la carte n'est pas proposée ;
  - un fichier rendu de plus de 1 000 000 octets est refusé ;
  - un fichier rendu dans une autre conversation, ou pour une autre personne, est refusé.

  Le guide de l'agent est à jour.
- **Issue 6, fichiers de l'ordinateur.** Chaque point est vérifié par un test :
  - la liste, **Télécharger** et la mention « non vérifié » s'affichent dans le panneau de
    l'ordinateur (test de composant) ;
  - le téléchargement passe par la passerelle et s'inscrit au registre (test existant ou ajouté) ;
  - les règles des trois sortes d'ordinateur : l'ordinateur d'une autre personne est refusé. Sur
    une instance à services, le propriétaire d'un « Isolé » publié voit les fichiers de l'ordinateur
    isolé, et un membre de la publication ceux de son propre ordinateur, jamais ceux de l'ordinateur
    isolé.

  Le guide de l'agent est à jour.

## Découpage en issues

Toutes dans le dépôt escouade. La configuration du modèle de document d'une instance vit dans le
dépôt de cette instance, pas ici. Les issues qui touchent l'interface lisent Modern Web Guidance,
et leurs textes suivent la compétence `openbot-copy`.

1. **« Copier » garde la mise en forme, et les CSV du navigateur sont neutralisés** (« Ce qu'on
   ajoute », 1 et 6). Palier B, étape v1 proposée (question 1). Zone sensible : non. Prérequis :
   aucun. Interface web. Guides `agents.md` et `projet-deliberation.md`.
2. **Rendre un texte en `.odt` et `.docx`, au modèle de document de l'instance** (« Ce qu'on
   ajoute », 2 à 4). Palier B, pilote administration. Zone sensible : **oui**, une migration
   (`server/drizzle/`) pour marquer la pièce jointe produite et garder sa source ; l'issue suit la
   règle des migrations (label `migration`). Prérequis : aucun ; #609 si elle est fusionnée avant.
   Interface web (la ligne du fichier). Guides `agents.md` et `administrateurs.md`, glossaire
   (« modèle de document »).
3. **Rendre un tableau en `.ods`, `.xlsx` et `.csv`, sans formule venue du contenu** (« Ce qu'on
   ajoute », 5 et 6). Palier B, pilote administration. Zone sensible : non ; la neutralisation du
   `.csv` de Fichiers se fait dans `lasuite-drive.ts`, hors de `server/src/approvals/`. Si l'issue
   doit toucher `server/src/approvals/`, elle le devient. Prérequis : les issues 1 et 2.
   Un nouveau banc de mutants. Guides `agents.md`, `preparation-budgetaire.md` et `rssi.md`.
4. **Le PDF d'un texte, par un service de rendu sans réseau** (« Ce qu'on ajoute », 7). Palier B,
   pilote administration. Zone sensible : **oui**, sortie réseau : un Chromium lancé pour le serveur
   est un nouvel appel possible vers l'extérieur, et un test qui intercepte les requêtes ne prouve
   pas, sans #609, que le processus n'a pas de réseau. Elle touche `docker-compose.yml` et
   `agent-computer/Dockerfile` (le code du service, la police), que la tâche de la CI qui construit
   l'image de l'ordinateur vérifie. Prérequis : l'issue 2. Guides `agents.md`,
   `administrateurs.md` et `rssi.md`.
5. **Déposer un fichier rendu dans Fichiers** (« Ce qu'on ajoute », 8). Palier B, pilote
   administration. Zone sensible : **oui**, la carte de validation (`server/src/approvals/`).
   Prérequis : l'issue 2, puis les issues 3 et 4 pour leurs formats. Interface web (la carte). Guide
   `agents.md`.
6. **Les fichiers de l'ordinateur du collègue IA, à l'écran** (« Ce qu'on ajoute », 9). Palier C,
   pilote administration. Zone sensible : non (`supervisor/` n'est pas touché). Prérequis : aucun.
   Interface web. Guide `agents.md`.
