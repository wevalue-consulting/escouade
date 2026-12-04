<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 07 · Les visages des collègues IA

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish.

Étape : v1 (béret et états), pilote administration (dépôt d'un avatar). Lot : hors lot.

## Pourquoi

Un collègue IA avec un visage et un rôle clair se reconnaît d'un coup d'œil. L'agent doit voir sans
lire qui est le chef d'équipe, et si un collègue travaille, attend sa validation ou a fini.

## Objectifs et non-objectifs

Objectifs :

- Le chef d'équipe se reconnaît partout à son béret, sur une tête livrée comme sur une image déposée.
- L'état d'un collègue IA se voit dans la conversation et dans la barre latérale, sans reposer sur la
  seule couleur.
- Un administrateur choisit l'avatar d'un collègue IA parmi les têtes livrées (v1), ou en déposant
  une image (pilote administration).

Non-objectifs :

- De nouvelles têtes : les 24 existantes suffisent pour la v1.
- Un avatar déposé qui change d'expression.

## Ce qui existe déjà

- **Les 24 têtes** (`app/src/components/agents/colleague-face.tsx`, PR
  [#1](https://github.com/wevalue-consulting/escouade/pull/1)), au style des maquettes
  (`docs/maquettes/`). La tête vient d'une graine propre au collègue (`avatarSeed`), et un écran de
  choix existe (`face-picker.tsx`).
- **Cinq états animés** dans le composant (`idle`, `working`, `thinking`, `waiting`, `done`) : au repos, au travail, réfléchit, attend une validation
  (pastille rouge), a fini (pastille verte). Ils s'arrêtent sous `prefers-reduced-motion`. Mais la
  conversation et la barre latérale ne passent pas l'état au composant : on n'y voit que la tête au
  repos. Le serveur sait déjà quels collègues travaillent dans un canal
  (`server/src/channels/working.ts`).
- **Le béret** est l'accessoire de deux têtes, dont `tete-06`, celle de l'Assistant général du paquet
  par défaut. Il n'est lié à aucun rôle. Chaque tête a un seul accessoire : dessiner le béret sur la
  tête remplacerait des lunettes ou un chapeau.
- **Le texte alternatif** est le nom du collègue, sans son état.
- **Les pièces jointes** sont stockées par Escouade, avec un type reconnu sur le contenu
  (`attachment-mime.ts` reconnaît le PNG) et des plafonds de taille. Elles sont servies depuis
  l'origine de l'application.
- **Rien ne stocke d'avatar déposé** aujourd'hui.

## Ce qu'on ajoute

1. **Le béret devient le signe du chef d'équipe.** C'est une petite pastille en forme de béret,
   superposée en haut de l'avatar d'un collègue marqué chef d'équipe (spec 01), sur toute tête livrée
   comme sur une image déposée. Les têtes qui portaient un béret comme accessoire en reçoivent un
   autre. On voit la pastille dans la barre latérale, dans la conversation et à l'étape « Vos
   collègues IA » de la première connexion (spec 03), puis dans le catalogue quand il existera (spec 02).
2. **L'état visible.** La conversation et la barre latérale passent l'état au composant. En plus de
   l'animation, un marqueur d'état est superposé en bas de l'avatar : une forme par état visible
   (quatre, « réfléchit » et « au travail » partageant la leur, question ouverte 1), pas seulement
   une couleur, rouge pour « attend une validation » comme la pastille actuelle. Ce marqueur fonctionne aussi sur un
   avatar déposé.
3. **Le texte alternatif dit le rôle et l'état** : « Subventions, au travail » ; « Chef d'équipe,
   attend votre validation ». Un changement de texte alternatif n'est pas annoncé par un lecteur
   d'écran : le passage à « attend votre validation », et lui seul, est aussi annoncé par une région
   `aria-live` polie.
4. **Déposer un avatar** (pilote administration) : une image PNG seulement, carrée, 512 pixels au
   plus, 200 Ko au plus. Le type et la taille sont vérifiés à partir du contenu du fichier, pas de son
   nom, en reprenant la reconnaissance des pièces jointes (`sniffMimeType`), et l'en-tête PNG (taille
   déclarée) est lu avant tout décodage. Les métadonnées de l'image sont retirées. Les fichiers sont
   stockés par Escouade, dans le stockage des pièces jointes, et servis depuis une origine séparée de
   celle de l'interface d'Escouade, avec un type imposé et `X-Content-Type-Options: nosniff`. Cette
   origine demande un nom, un certificat et une entrée `img-src` dans la politique de sécurité du
   contenu, à décrire dans le guide d'installation.

## Autres voies écartées

1. **Accepter le SVG.** Écartée (arbitrage de Félix, #68) : un SVG peut porter du script, donc une
   attaque stockée contre tout agent qui voit l'avatar.
2. **Convertir à la volée tout format déposé en PNG.** Écartée pour la v1 : une bibliothèque de
   traitement d'images de plus, pour un besoin qu'un PNG couvre.
3. **Dire l'état par l'expression du visage seule.** Écartée : un avatar déposé n'a pas d'expression,
   et une expression ne suffit pas à tous les agents. Le marqueur superposé fonctionne pour tous.
4. **Garder le béret sur deux têtes au choix.** Écartée : le béret ne dirait plus rien du rôle.
5. **Dessiner le béret à la place de l'accessoire de la tête.** Écartée : il effacerait l'accessoire
   et ne marcherait pas sur une image déposée.
6. **Le dépôt d'avatar en v1.** Écartée : les 24 têtes suffisent à l'instance WeValue, et le dépôt
   demande un stockage et une origine séparée. Il vient avec le pilote, pour les administrations qui
   veulent leurs propres images.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un fichier déposé piégé (script, image malformée). | PNG seulement, type vérifié sur le contenu, taille bornée, origine séparée, type imposé à la lecture. |
| La pastille du béret et le marqueur d'état se gênent sur un petit avatar. | Béret en haut, état en bas ; essai à la plus petite taille de la barre latérale. |
| L'état ne se perçoit pas sans la couleur. | Une forme par état et un texte alternatif qui dit l'état. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`, déjà en place. |
| L'avatar d'une administration reprend la charte ou les dessins d'un autre produit. | Le guide administrateurs rappelle qu'on ne dépose que des images dont on a les droits. |

## Questions ouvertes

1. Quatre états visibles ou cinq ? « Réfléchit » et « au travail » se distinguent mal en petit.
   Proposition : un seul marqueur pour les deux (« au travail »), l'animation gardant la nuance.

## Terminé quand

- Le chef d'équipe porte sa pastille de béret dans la barre latérale, la conversation et l'étape
  « Vos collègues IA », sur une tête livrée comme sur une image déposée, test à l'appui.
- Les états se voient dans la conversation et dans la barre latérale, sur une tête livrée comme sur
  une image déposée, par une forme et pas seulement par une couleur, test à l'appui.
- Aucune tête livrée ne porte plus le béret comme accessoire, test à l'appui.
- Le passage à « attend votre validation » est annoncé par un lecteur d'écran, test à l'appui.
- Le texte alternatif d'un avatar dit le nom, le rôle de chef d'équipe s'il l'est, et l'état, test à
  l'appui.
- Pilote : un administrateur dépose un PNG comme avatar ; un SVG, un SVG renommé en `.png` ou un
  fichier trop lourd est refusé par un message de refus, test à l'appui ; le fichier est servi depuis
  une origine séparée, avec `nosniff` et sans métadonnées, test à l'appui.
- Page du guide `docs/guide/administrateurs.md` à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`.

1. Pastille du béret, états visibles dans la conversation et la barre latérale, texte alternatif et
   annonce (v1). Prérequis : spec 01, issue 2 (marqueur chef d'équipe).
2. Envoi d'un avatar en PNG, stockage et origine séparée (pilote administration). Prérequis :
   issue 1.
