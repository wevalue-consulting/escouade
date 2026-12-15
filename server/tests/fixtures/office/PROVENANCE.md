<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# D'où viennent les fichiers de ce dossier

Des documents fictifs, sans aucune donnée réelle, enregistrés par un vrai logiciel de bureautique.
Les autres documents des tests sont construits par programme (`server/tests/fixtures/office.ts`) ;
ceux-ci montrent que la lecture tient sur la forme qu'un logiciel donne à ces formats.

| Fichier | Enregistré par | Tests |
| --- | --- | --- |
| `rapport-textutil.docx`, `rapport-textutil.odt` | `textutil` de macOS (le moteur de texte Cocoa) | `office-text.test.ts` |
| `compte-rendu-libreoffice.odt` | LibreOffice 26.8.3.1, Writer (macOS, arm64) | `office-vrais-fichiers.test.ts` |
| `budget-libreoffice.ods` | LibreOffice 26.8.3.1, Calc (macOS, arm64) | `office-vrais-fichiers.test.ts` |
| `note-service-word.docx` | Microsoft Word 16 pour Mac (16.115.3) | `office-vrais-fichiers.test.ts` |
| `budget-excel.xlsx` | Microsoft Excel 16 pour Mac (16.115.2) | `office-vrais-fichiers.test.ts` |
| `presentation-powerpoint.pptx` | Microsoft PowerPoint 16 pour Mac (16.115.3), auteur anonymisé à la main | `office-vrais-fichiers.test.ts` |
| `presentation-libreoffice.odp` | LibreOffice 26.8.3.1, Impress (macOS, arm64), par une macro | `office-vrais-fichiers.test.ts` |
| `note-service-word-chiffree.docx`, `budget-excel-chiffre.xlsx`, `presentation-powerpoint-chiffree.pptx` | les trois fichiers Microsoft ci-dessus, chiffrés par msoffcrypto-tool 5.4.2 | `fichier-composite.test.ts`, `office-text.test.ts`, `office-attachments-routes.test.ts`, `microsoft-graph-office.test.ts` |
| `ancien-textutil.doc` | `textutil` de macOS, format Word 97 binaire | les mêmes |

## textutil

Une page HTML inventée (un titre, un sous-titre, un paragraphe, deux listes, un tableau de deux
colonnes), convertie par `textutil -convert docx` et `textutil -convert odt`. `docProps/core.xml`
est vide.

## LibreOffice (#1408)

Le 15 décembre 2026. Le contenu est écrit à la main en OpenDocument plat, dans `sources/` :
`compte-rendu-libreoffice.fodt` et `budget-libreoffice.fods`. LibreOffice l'enregistre ensuite sans
interface, avec un profil neuf et vide :

```bash
soffice -env:UserInstallation=file:///<dossier vide> --headless --convert-to odt:writer8 sources/compte-rendu-libreoffice.fodt
soffice -env:UserInstallation=file:///<dossier vide> --headless --convert-to ods:calc8 sources/budget-libreoffice.fods
```

LibreOffice relit le document et réécrit tout le paquet à sa façon :

- les styles et les styles automatiques ;
- `settings.xml`, `manifest.rdf` et la vignette `Thumbnails/thumbnail.png` ;
- ses extensions `loext:` et `calcext:` ;
- `office:version="1.4"` et son `meta:generator`.

Le contenu vient de la source : le texte, le commentaire, les deux modifications suivies, la
section masquée, les valeurs, les formules et la valeur enregistrée de chaque formule. Il n'a pas
été saisi dans la fenêtre de Writer ou de Calc.

Relancées avec un profil neuf, ces commandes redonnent les mêmes parties. Seuls diffèrent les
identifiants tirés au hasard : les `rsid` et ceux des modifications suivies (`ct…`). La revue de
la PR 1451 l'a vérifié.

**Le profil neuf compte.** Avec un profil habituel, LibreOffice inscrit le nom de son utilisateur
(Outils > Options > LibreOffice > Données d'identité) comme auteur, et son imprimante dans
`settings.xml`. Le test « aucune propriété ne porte de nom de personne… » de
`office-vrais-fichiers.test.ts` sert de garde-fou : il échoue si un fichier régénéré en porte.

Ce que contiennent les deux fichiers :

- **le `.odt`** : un titre et deux sous-titres, une liste à puces et une liste numérotée, un
  tableau (une fusion de trois colonnes et une fusion de deux lignes), une note de bas de page, un
  commentaire, une suppression et un ajout suivis, une section masquée, un en-tête, et un pied de
  page avec le numéro de page ;
- **le `.ods`** : la feuille « Budget », visible, et la feuille « Paramètres », masquée. On y
  trouve des dates, des montants à deux décimales, et des formules qui renvoient à la feuille
  masquée, plus deux sommes. Deux plages sont fusionnées (A1:D1 et A7:B7), une ligne est masquée
  (la 6), et la cellule C3 porte un commentaire.

## Word et Excel (#1406)

Le 15 décembre 2026, avec l'accord de Félix (#1406).

1. **Le fichier de départ.** LibreOffice 26.8.3.1 l'a enregistré en `.docx` et `.xlsx`, à partir
   d'une source en OpenDocument plat écrite à la main. La méthode est celle de la section précédente
   (`--convert-to 'docx:MS Word 2007 XML'` et `'xlsx:Calc MS Excel 2007 XML'`). Ce fichier et sa
   source sont gardés hors du dépôt.
2. **Word et Excel.** La session de pilotage du Mac a ouvert chaque fichier dans Word 16 et Excel 16
   pour Mac (Word 16.115.3 et Excel 16.115.2 étaient installés ce jour-là). Elle a ajouté, par le
   dictionnaire AppleScript de chaque application, un commentaire et une modification suivie dans
   Word, et une note dans Excel. Ce sont donc Word et Excel qui les ont écrits.
3. **L'enregistrement.** La case « Supprimer les informations personnelles de ce fichier à
   l'enregistrement » était cochée sur chaque document. Les fichiers ont été enregistrés dans un
   dossier local, hors de OneDrive.

Word et Excel ont réécrit le paquet : les parties, les propriétés, les espaces de noms et les
identifiants sont les leurs. Il reste deux traces de LibreOffice, gardées telles quelles :
- le nom de la palette de couleurs du thème, « LibreOffice » ;
- dans le classeur, une extension `loext` de `xl/workbook.xml`.

La revue de la PR 1471 l'a relevé. La case cochée se voit dans les fichiers : `<w:removePersonalInformation/>` dans
`word/settings.xml`, et `filterPrivacy="1"` dans `xl/workbook.xml`. À la place du nom, Word et
Excel ont écrit « Auteur » (Word est en français), avec l'initiale « A ». Les fichiers n'ont ni
`word/people.xml`, ni `xl/persons/`, ni étiquette de confidentialité.

Ce que contiennent les deux fichiers :

- **le `.docx`** :
  - un titre et trois sous-titres, une liste à puces et une liste numérotée ;
  - un tableau, avec une fusion de trois colonnes et une fusion de deux lignes ;
  - une note de bas de page et une zone de texte (DrawingML, avec son repli VML) ;
  - un en-tête, et un pied de page avec le champ PAGE ;
  - un commentaire, et une modification suivie (une suppression et un ajout) ;
- **le `.xlsx`** :
  - la feuille « Budget », visible, et la feuille « Paramètres », masquée ;
  - des dates, des montants à deux décimales, des formules qui renvoient à la feuille masquée, et
    deux sommes ;
  - deux plages fusionnées (A1:D1 et A6:B6), et une note (un commentaire) en C4.

Avant d'ajouter un tel fichier, refaire la vérification sur toute l'archive. C'est ce que fait le
test « aucune propriété ne porte de nom de personne… » : il ne regarde pas seulement `docProps/`.
Un vrai fichier de Word ou d'Excel garde l'identité du compte Office dans ses commentaires, ses
modifications suivies, `word/people.xml` et `xl/persons/`.

## PowerPoint (#1455)

Le 15 décembre 2026, avec l'accord de Félix (#1455).

1. **Le fichier de départ.** LibreOffice Impress 26.8.3.1 l'a enregistré en `.pptx`
   (`--convert-to 'pptx:Impress MS PowerPoint 2007 XML'`, profil neuf), à partir d'une source en
   OpenDocument plat écrite à la main et gardée hors du dépôt. Il contient quatre diapositives
   (un titre, des objectifs à puces, un tableau, un brouillon masqué) et des notes de l'orateur
   sur les trois premières.
2. **PowerPoint.** La session de pilotage du Mac a ouvert ce fichier dans PowerPoint 16 pour Mac.
   Sur la diapositive 2, elle a ajouté un commentaire moderne et une réponse : PowerPoint les a
   écrits dans `ppt/comments/modernComment_101_0.xml` et `ppt/authors.xml`. Puis elle a enregistré
   dans un dossier local, hors de OneDrive. PowerPoint a réécrit le paquet. Seul le nom de la
   palette de couleurs du thème, « LibreOffice », est resté.
3. **L'anonymisation, à la main.** Ce jour-là, PowerPoint pour Mac n'avait pas l'option
   « Supprimer les informations personnelles de ce fichier à l'enregistrement ». La session de
   pilotage l'a cherchée dans les préférences Sécurité, Confidentialité et la recherche. Le
   fichier enregistré portait donc le nom de la personne et l'identifiant de son compte Office,
   à deux endroits seulement :
   - `cp:lastModifiedBy`, dans `docProps/core.xml` ;
   - l'auteur unique de `ppt/authors.xml` : `name`, `initials`, `userId` et `providerId`.

   Ces deux parties ont été réécrites à la main, après l'enregistrement :
   - `cp:lastModifiedBy` est vide ;
   - l'auteur devient `name="Auteur"`, `initials="A"`, `userId="Auteur"` et `providerId="None"`,
     sans fournisseur de compte. Les deux attributs sont gardés, avec une valeur neutre, plutôt que
     retirés, pour que la partie garde la forme qu'écrit PowerPoint.

   Le contenu des autres entrées est recopié octet pour octet. L'archive, elle, a été réécrite
   entière par le module `zipfile` de Python, avec :
   - les mêmes noms ;
   - le même ordre (`[Content_Types].xml` en premier) ;
   - la même méthode de compression (deflate) ;
   - les mêmes dates.

   Ses en-têtes et ses flux compressés ne sont donc plus ceux qu'écrit PowerPoint : la revue de la
   PR 1479 l'a relevé. Le commentaire et sa réponse renvoient toujours à leur auteur par son
   identifiant (`authorId`), qui n'a pas changé.

Avant l'anonymisation, aucune autre partie ne portait le nom ni le compte. Le fichier n'a pas de
vignette.

Le 15 décembre 2026, la session de pilotage a rouvert ce fichier anonymisé (celui de `main`) dans
PowerPoint 16 pour Mac. AppleScript y comptait une présentation ouverte, quatre diapositives et une
seule fenêtre de document, sans boîte de réparation. macOS n'a pas rendu de capture de la fenêtre :
la preuve tient à cet état, lu par AppleScript.

Ce que le fichier montre, et que nos fixtures écrites par programme ne montraient pas :
PowerPoint place la liste des réponses (`p188:replyLst`) avant le texte du commentaire
(`p188:txBody`). C'est l'ordre du schéma [MS-PPTX] que la revue de #1407 avait imposé.

## LibreOffice Impress (#1454)

Le 15 décembre 2026. Le contenu est écrit à la main en OpenDocument plat :
`sources/presentation-libreoffice.fodp`. Il compte quatre diapositives, chacune avec un titre :
- la première, la deuxième et la quatrième ont un corps à puces ;
- la troisième a un tableau ;
- la quatrième est masquée.

Des notes de l'orateur accompagnent les deux premières. La deuxième porte un commentaire
(`officeooo:annotation`) et une forme « Forme masquée… ». Le pied de page, la date et le numéro
sont dans la page maîtresse.

Deux choses ne passent pas par l'OpenDocument plat : LibreOffice les retire au chargement. La
forme masquée en est une : un `draw:display="none"` écrit dans la source est perdu. L'en-tête des
pages de notes en est une autre, et Impress n'a d'en-tête que là, ni sur les diapositives ni dans
leurs cadres. Une macro Python, `sources/presentation-libreoffice.py`, les fait donc écrire par
LibreOffice lui-même. LibreOffice la lance sans interface, avec un profil neuf où elle seule est
rangée (`<profil>/user/Scripts/python/`). Elle :
- charge la source ;
- rend la forme invisible par l'API (`Visible`) ;
- affiche un en-tête sur chaque page de notes (`IsHeaderVisible`, `HeaderText`) ;
- enregistre en `.odp` (`impress8`).

```bash
mkdir -p <profil neuf>/user/Scripts/python
cp sources/presentation-libreoffice.py <profil neuf>/user/Scripts/python/
ESCOUADE_SOURCE=<chemin>/sources/presentation-libreoffice.fodp \
ESCOUADE_CIBLE=<chemin>/presentation-libreoffice.odp ESCOUADE_JOURNAL=<chemin>/journal.txt \
soffice -env:UserInstallation=file:///<profil neuf> --headless --invisible --norestore \
  'vnd.sun.star.script:presentation-libreoffice.py$main?language=Python&location=user'
```

LibreOffice écrit la forme masquée `drawooo:display="none"`, dans son extension
(`http://openoffice.org/2010/draw`), et non `draw:display`. Avant #1454, le lecteur ne regardait
que `draw:display` : la forme masquée était lue et allait au modèle. Writer fait de même : une forme
qu'on y rend invisible s'écrit `drawooo:display="printer"`. La lecture regarde désormais les deux
attributs, dans les présentations comme dans les documents. Pour que LibreOffice garde le rôle de
titre et de corps des cadres (`presentation:class`), chacun porte un style de présentation, et
chaque page une disposition (`presentation:presentation-page-layout-name`). Sans eux, LibreOffice
en fait des cadres ordinaires.

## Documents protégés par un mot de passe et ancien format (#1546)

Le 15 décembre 2026. Un document Office protégé par un mot de passe n'est plus une archive ZIP : il
est rangé dans un fichier composite d'OLE (MS-CFB), sous les flux `EncryptionInfo` et
`EncryptedPackage` (MS-OFFCRYPTO, chiffrement « Agile », celui de Word, Excel et PowerPoint depuis
2010). Les trois fichiers chiffrés sont les fichiers Microsoft de ce dossier, chiffrés avec le mot de
passe fictif `fictif` par msoffcrypto-tool 5.4.2 (MIT), dans un environnement Python à part :

```bash
msoffcrypto-tool -e -p fictif note-service-word.docx note-service-word-chiffree.docx
msoffcrypto-tool -e -p fictif budget-excel.xlsx budget-excel-chiffre.xlsx
msoffcrypto-tool -e -p fictif presentation-powerpoint.pptx presentation-powerpoint-chiffree.pptx
```

Ils n'ont pas été chiffrés par Word lui-même : la lecture n'en regarde que le répertoire, que les
deux outils écrivent selon MS-CFB, et les tests construisent aussi des répertoires champ par champ
(secteurs de 4 096 octets, FAT prolongée par un secteur DIFAT). `ancien-textutil.doc` vient d'une
page HTML inventée (un titre, un paragraphe), convertie par `textutil -convert doc` : un fichier
composite sans paquet chiffré, qui doit rester refusé comme ancien format.
