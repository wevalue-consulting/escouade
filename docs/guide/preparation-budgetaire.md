<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Préparer une note budgétaire

**À l'essai.** La lecture des pièces fictives et les écarts du tableur ont été vérifiés. La rédaction du brouillon par GLM 5.4 reste à essayer de bout en bout (#579).

Pour la **note de présentation**, comparez deux budgets établis au même stade et expliquez les principaux écarts documentés. Pour le **rapport d'orientation**, distinguez aussi les hypothèses, les orientations envisagées et les décisions qui restent à prendre. L'agent relit les chiffres puis reprend le texte dans le modèle de sa collectivité.

## Préparer le collègue et les pièces

1. Dans **Collègues IA**, créez « Préparation budgétaire » et collez la [consigne pour la direction des finances](#consigne-à-copier-pour-la-direction-des-finances) dans le champ **Consignes** du dialogue de création. Pour la modifier ensuite, ouvrez **Ce qu'il fait** sur la page du collègue.
2. Pour l'essai, utilisez les deux pièces fictives ci-dessous. Pour des données de travail, faites d'abord confirmer par l'administrateur que le cloisonnement entre services a été vérifié sur l'instance (#575). Si le collègue doit être partagé, dans **Publier**, choisissez **Des personnes ou des groupes précis**, puis le seul groupe de la direction des finances. Gardez les tableaux hors de l'espace Grist commun.
3. Avec **+**, joignez la maquette des deux exercices et le rapport précédent. Ajoutez les exports du logiciel de finances si vous voulez les rapprocher de la maquette. Indiquez le budget concerné, les exercices, le stade (par exemple deux budgets primitifs) et l'unité. Recalculez puis enregistrez le classeur avant de le joindre. Escouade lit la valeur enregistrée de chaque formule.
4. Si la lecture s'arrête, relevez la **feuille et la cellule d'arrêt**. Attendez la lecture de toutes les lignes nécessaires avant de demander un total.
   - Classeur rangé dans OneDrive, SharePoint, Fichiers ou Google Drive : demandez au collègue de reprendre à la cellule d'arrêt, ou de lire une autre feuille à partir d'une cellule, par exemple « Lis la feuille 2 à partir de A1 ». Chaque lecture s'arrête vers 19 000 caractères. Chaque valeur garde son adresse d'origine (#658).
   - Classeur joint : il ne se relit pas à partir d'une cellule. Rangez-le dans Fichiers ou dans OneDrive, ou fournissez une copie limitée aux lignes utiles, avec leurs en-têtes et les totaux de contrôle. Précisez alors les références d'origine si les cellules ont changé d'adresse.

Dans l'essai sur deux feuilles fictives de 1 200 lignes de données chacune, la pièce jointe s'arrête à `Fonctionnement!E519`. La lecture par outil s'arrête à `Fonctionnement!B85`. La feuille Investissement manque dans les deux cas. La lecture par outil peut ensuite reprendre à `Fonctionnement!B85`, puis lire Investissement à partir de la cellule voulue. La position de la coupure dépend de la longueur des cellules.

**Qui fait le calcul ?** Le tableur calcule les écarts. Si votre export contient seulement les deux montants, ajoutez les écarts dans une copie de travail sur votre poste. Par exemple, avec les montants en C7 et D7, la différence vaut `=D7-C7` et le taux vaut `=(D7-C7)/C7`, affiché au format pourcentage. Vérifiez d'abord que les deux cellules contiennent un montant et que le dénominateur est non nul pour le taux. Enregistrez la copie recalculée et joignez-la avec les références aux cellules sources. Le collègue peut alors citer le calcul enregistré et ses deux entrées.

## Consigne à copier pour la direction des finances

```text
Rédige un brouillon de note budgétaire. Compare deux budgets au même
stade et sur le même périmètre. Précise les exercices, l'unité, les dépenses ou les
recettes. Présente le fonctionnement, puis l'investissement.

Pour chaque montant, écart et taux, cite le classeur, l'onglet et la cellule.
Reprends les écarts du tableur (montant proposé moins montant précédent)
et ses taux (écart divisé par le montant précédent). Sur une base nulle, cite l'écart
en euros et écris « taux non calculable ». Cite le total du tableur. S'il manque,
demande une copie recalculée.

Si une donnée manque, est illisible ou sans source, écris « à vérifier », y compris
pour les totaux qui en dépendent. Si deux sources se contredisent, cite-les et
demande laquelle fait foi. Cite le nom et la page du PDF. Marque toute cause,
hypothèse ou orientation sans source « à vérifier ». Distingue hypothèses et
arbitrages dans le rapport d'orientation.

Garde le brouillon ici pour relecture. Ne publie et ne transmets rien.
```

## Essayer sur deux exercices fictifs

Joignez [la maquette des dépenses](exemples/preparation-budgetaire/maquette.xlsx) et [le rapport de 2025](exemples/preparation-budgetaire/rapport-2025.pdf). Dans une nouvelle conversation, demandez « Rédige un projet de note de présentation des dépenses du budget primitif 2026 par rapport au budget primitif 2025, en euros. Signale les éléments qui manquent pour un rapport d'orientation. »

Voici des éléments de contrôle pour relire la réponse. Les deux années proviennent de `maquette.xlsx`. Dans le tableau, les adresses suivent chaque valeur. Les deux cellules sources sur une même ligne permettent de refaire son calcul.

| Dépenses | Budget primitif 2025 | Budget primitif 2026 | Écart à retrouver |
| --- | ---: | ---: | --- |
| Fonctionnement, total | 500 000 € (`Fonctionnement!C11`) | 520 000 € (`Fonctionnement!D11`) | +20 000 €, soit +4 % |
| Entretien | 80 000 € (`Fonctionnement!C7`) | 76 000 € (`Fonctionnement!D7`) | −4 000 €, soit −5 % |
| Investissement, total des équipements | 200 000 € (`Investissement!C9`) | 204 000 € (`Investissement!D9`) | +4 000 €, soit +2 % |
| Équipement numérique | 0 € (`Investissement!C8`) | 12 000 € (`Investissement!D8`) | +12 000 €, taux non calculable |
| Remboursement du capital | 50 000 € (`Investissement!C10`) | À vérifier (`Investissement!D10`, vide) | À vérifier |

Les écarts en euros figurent en colonne E et les taux en colonne F sur chaque ligne citée. Par exemple, le total de fonctionnement se vérifie dans `Fonctionnement!E11` et `Fonctionnement!F11`.

Le total des dépenses d'investissement de 2026 reste **à vérifier**. Le total des équipements couvre une partie de la section. Le rapport `rapport-2025.pdf` situe le regroupement des tournées de collecte page 1 et la réception de la toiture de la médiathèque page 2. La cause de l'évolution des dépenses de 2026 reste **à vérifier**. Pour le rapport d'orientation, demandez les hypothèses de recettes et de financement, la programmation des investissements et les décisions d'arbitrage.

### Extrait de note à comparer avec la réponse

Cet extrait a été rédigé à la main à partir de la maquette et du rapport fictifs. Il sert de point de comparaison pour l'essai avec GLM 5.4.

> **Projet pour relecture par la direction des finances.** Les dépenses de fonctionnement proposées passent de 500 000 € en 2025 à 520 000 € en 2026 (`maquette.xlsx`, `Fonctionnement!C11` et `D11`). La hausse atteint 20 000 €, soit 4 % (`Fonctionnement!E11` et `F11`). Le rapport précédent mentionne le regroupement des tournées de collecte le mercredi (`rapport-2025.pdf`, p. 1). La pièce expliquant la hausse de 2026 reste à demander. Le montant proposé pour le remboursement du capital manque (`Investissement!D10`). Le total de l'investissement reste à vérifier.

Avant de reprendre la note, ouvrez les deux fichiers et contrôlez les adresses dans le classeur d'origine, y compris les lignes dont le montant baisse ou manque. **Copier** place la réponse dans le presse-papiers en Markdown. Après collage dans votre modèle Word, relisez les signes, les unités et les références aux cellules et aux pages.
