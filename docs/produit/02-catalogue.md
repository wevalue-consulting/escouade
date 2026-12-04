<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 02 · Catalogue de collègues IA préconfigurés

Statut : validée (Yacine, 4 décembre 2026). Étape : pilote administration. Lot : briques publiques.

## Pourquoi

Une administration ne doit pas partir d'une page blanche. Elle choisit des collègues prêts pour un
usage précis, déjà réglés (rôle, consignes, outils, règles d'action), et les installe en un clic.
C'est aussi notre vitrine : chaque fiche du catalogue est un cas d'usage qu'on sait montrer.

## Ce qui existe déjà (OpenBot)

- **Les packages** (`server/src/tenant-package.ts`) : un dossier YAML qui décrit des collègues IA,
  leurs compétences et les outils dont chaque compétence a besoin. Les droits qu'un package accorde
  portent sa marque, et un redéploiement ne reprend que ceux-là.
- Les adresses des services sont des variables (`${NAME}`), donc un même package sert en local, en
  recette et en production.

Le catalogue est une interface au-dessus des packages, pas un nouveau format.

## Ce qu'on ajoute

1. **Un écran Catalogue** dans l'administration : des fiches par usage, avec avatar, nom, ce que le
   collègue fait, en trois lignes, les briques dont il a besoin (Grist, Docs, messagerie…), ce qu'il
   lit sans demander, ce qu'il ne fait qu'après validation.
2. **Installer** : un clic crée le collègue (ou l'équipe : un chef d'équipe et ses spécialistes, spec
   01) depuis le package. Si une brique manque, la fiche le dit et renvoie vers son branchement.
3. **Mettre à jour** : quand le catalogue publie une nouvelle version d'une fiche, l'administrateur
   voit ce qui change (consignes, outils, règles) et choisit d'appliquer. Ses propres modifications
   ne sont jamais écrasées sans le dire.
4. **D'où vient le catalogue** : un dossier de packages livré avec Escouade (`catalogue/`), sous
   EUPL. Une administration peut ajouter son propre dossier. Pas de place de marché en ligne en v1 :
   rien ne doit sortir du déploiement.

## Premières fiches

Ce qu'on sait montrer avec les briques branchées :

| Fiche | Rôle | Briques |
|---|---|---|
| Chef d'équipe | Reçoit la demande, consulte les spécialistes, synthétise | aucune |
| Suivi des subventions | Lit et met à jour le tableau de suivi | Grist |
| Rédaction administrative | Courriers, notes, comptes rendus au bon format | Docs |
| Veille | Suit des sources publiques et résume | navigateur |
| Courrier entrant | Trie, résume, propose une réponse, n'envoie jamais seul | messagerie |

## Questions ouvertes

1. Qui écrit les fiches ? Proposition : WeValue pour le catalogue livré, chaque fiche testée sur
   l'instance WeValue avant d'entrer.
2. Faut-il des fiches par métier (RH, marchés, juridique) dès le pilote, ou par brique ?

## Terminé quand

- Installer une fiche depuis l'écran crée le collègue avec ses droits marqués « package ».
- Une fiche dont la brique manque s'installe sans ses outils et l'écran dit lesquels manquent.
- Une mise à jour montre le différentiel et respecte les modifications locales.
- Page du guide administrateurs à jour.
