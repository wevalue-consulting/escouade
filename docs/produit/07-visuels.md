<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 07 · Les visages des collègues IA

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)). Étape : v1. Lot : hors lot.

## Pourquoi

Un collègue IA avec un visage et un rôle clair se reconnaît d'un coup d'œil. L'agent doit voir sans
lire qui est le chef d'équipe, et si un collègue travaille, attend sa validation ou a fini.

## Objectifs et non-objectifs

Objectifs :

- Le chef d'équipe se reconnaît partout à son béret.
- L'état d'un collègue IA se voit dans la conversation et dans la barre latérale, sans reposer sur la
  seule couleur.
- Un administrateur choisit l'avatar d'un collègue IA, parmi les têtes livrées ou en déposant une
  image.

Non-objectifs :

- De nouvelles têtes : les 24 existantes suffisent pour la v1.
- Un avatar déposé qui change d'expression.

## Ce qui existe déjà

- **Les 24 têtes** (`app/src/components/agents/colleague-face.tsx`, PR
  [#1](https://github.com/wevalue-consulting/escouade/pull/1)), au style des maquettes
  (`docs/maquettes/`). La tête vient d'une graine propre au collègue (`avatarSeed`), et un écran de
  choix existe (`face-picker.tsx`).
- **Cinq états animés** dans le composant : au repos, au travail, réfléchit, attend une validation
  (pastille rouge), a fini (pastille verte). Ils s'arrêtent sous `prefers-reduced-motion`. Mais la
  conversation et la barre latérale ne passent pas l'état au composant : on n'y voit que la tête au
  repos.
- **Le béret** est l'accessoire de deux têtes, dont `tete-06`, celle de l'Assistant général du paquet
  par défaut. Il n'est lié à aucun rôle.
- **Le texte alternatif** est le nom du collègue, sans son état.
- **Rien ne stocke de fichier déposé** par un administrateur aujourd'hui.

## Ce qu'on ajoute

1. **Le béret devient le signe du chef d'équipe.** Il est dessiné sur la tête d'un collègue marqué
   chef d'équipe (spec 01), quelle que soit sa tête, et retiré des têtes qui le portaient par défaut.
   On le voit dans la barre latérale, dans la conversation, dans le catalogue (spec 02) et à l'étape
   « Votre équipe » de la première connexion (spec 03).
2. **L'état visible.** La conversation et la barre latérale passent l'état au composant. En plus de
   l'animation, un marqueur d'état est superposé à l'avatar : une forme par état (pas seulement une
   couleur), rouge pour « attend une validation » comme la carte. Ce marqueur marche aussi sur un
   avatar déposé.
3. **Le texte alternatif dit l'état** : « Subventions, au travail ».
4. **Déposer un avatar** : une image PNG seulement, carrée, 512 pixels au plus, 200 Ko au plus. Le
   type et la taille sont vérifiés à partir du contenu du fichier, pas de son nom. Les fichiers sont
   stockés par Escouade et servis depuis une origine séparée de celle de l'application.

## Autres voies écartées

1. **Accepter le SVG.** Écartée (arbitrage de Félix, #68) : un SVG peut porter du script, donc une
   attaque stockée contre tout agent qui voit l'avatar.
2. **Convertir à la volée tout format déposé en PNG.** Écartée pour la v1 : une bibliothèque de
   traitement d'images de plus, pour un besoin qu'un PNG couvre.
3. **Dire l'état par l'expression du visage seule.** Écartée : un avatar déposé n'a pas d'expression,
   et une expression ne suffit pas à tous les agents. Le marqueur superposé marche pour tous.
4. **Garder le béret sur deux têtes au choix.** Écartée : le béret ne dirait plus rien du rôle.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un fichier déposé piégé (script, image malformée). | PNG seulement, type vérifié sur le contenu, taille bornée, origine séparée. |
| L'état ne se perçoit pas sans la couleur. | Une forme par état et un texte alternatif qui dit l'état. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`, déjà en place. |
| L'avatar d'une administration reprend la charte ou les dessins d'un autre produit. | Le guide administrateurs rappelle qu'on ne dépose que des images dont on a les droits. |

## Questions ouvertes

1. Quatre états visibles ou cinq ? « Réfléchit » et « au travail » se distinguent mal en petit.
   Proposition : un seul marqueur pour les deux (« au travail »), l'animation gardant la nuance.
2. Où stocker les fichiers déposés ? Proposition : dans le même stockage que les pièces jointes, s'il
   sert déjà depuis une origine séparée ; sinon le décider dans l'issue.

## Terminé quand

- Le chef d'équipe porte son béret dans la barre latérale, la conversation, le catalogue et l'étape
  « Votre équipe ».
- Les états se voient dans la conversation et dans la barre latérale, par une forme et pas seulement
  par une couleur, test à l'appui.
- Le texte alternatif d'un avatar dit le nom et l'état, test à l'appui.
- Un administrateur change l'avatar d'un collègue IA, parmi les têtes ou en déposant un PNG ; un SVG
  ou un fichier trop lourd est refusé par une phrase, test à l'appui.
- Page du guide `docs/guide/administrateurs.md` à jour.

## Découpage en issues

1. Béret du chef d'équipe et états visibles dans la conversation et la barre latérale (v1).
2. Dépôt d'un avatar en PNG, stockage et origine séparée (v1).
