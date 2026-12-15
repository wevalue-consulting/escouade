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

Les fichiers de Word et d'Excel viennent avec #1406.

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

Relancées avec un profil neuf, ces commandes redonnent les mêmes parties. Seuls les identifiants
tirés au hasard (`rsid`) diffèrent. La revue de la PR 1451 l'a vérifié.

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
