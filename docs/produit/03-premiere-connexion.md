<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 03 · La première connexion

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)). Étape : v1. Lot : hors lot.

## Pourquoi

Un agent qui arrive sur Escouade doit comprendre en une minute ce que fait un collègue IA, ce qui lui
sera toujours demandé avant d'agir, et réussir une première tâche. Sinon il ne revient pas.

## Objectifs et non-objectifs

Objectifs :

- Arriver dans la conversation de départ en trois clics au plus.
- Y trouver des propositions de première tâche qui parlent des collègues IA installés.
- Voir une vraie carte de validation, expliquée, à la première écriture.

Non-objectifs :

- Un tutoriel obligatoire : chaque étape se passe.
- Une visite qui surligne l'interface élément par élément.

## Ce qui existe déjà

- **Le parcours d'accueil** (`app/src/routes/_authed/onboarding.tsx`) : une étape Bienvenue, avec une
  animation, la phrase de ce que les collègues IA demandent toujours (« avant de supprimer,
  d'envoyer, de partager, de publier ou de payer », `app/src/components/approvals/ask-first-copy.ts`)
  et l'interrupteur « Vigilance renforcée » (une validation avant toute modification) ; puis une
  étape Nom, sautée quand le nom est déjà connu. Le reste attend l'application.
- **La conversation de départ** : créée une fois par personne (`starterTourChannelId`), avec des
  propositions cliquables (`app/src/components/starter-tour/suggestions.ts`). Leur contenu vient du
  projet d'origine : un graphique de Hacker News, une visite de Google Maps.
- **La carte de validation** (`app/src/components/approvals/inline-approval.tsx`) : cinq choix,
  « Autoriser une fois », « Pour cette conversation », « Toujours ici », « Refuser » et « Je l'ai fait
  moi-même ». Une carte fermée, pour les actions les plus sensibles, n'en propose que deux.
- **L'entrée « Escouade pour les organisations »** dans la barre de navigation (dialogue
  `team-features`, « OpenBot for Business » dans le projet d'origine), et le lien vers l'édition
  commerciale de l'amont sur la page d'accueil (`business-link.tsx`). Elles présentent une offre
  qu'Escouade n'a pas.

## Ce qu'on ajoute

1. **Bienvenue** : une phrase sur ce qu'est un collègue IA, en plus de ce qui existe. « Vigilance
   renforcée » est activée par défaut quand le déploiement le demande ; le paquet par défaut d'une
   administration le demande.
2. **Votre équipe** : une étape qui présente les collègues IA de l'administration, avec leur avatar et
   leur rôle en une ligne, le chef d'équipe en premier. Son bouton mène à la conversation de départ.
   Avec Bienvenue et Nom, cela fait trois clics au plus ; deux quand le nom est connu.
3. **Première tâche guidée** : la conversation de départ propose trois tâches tirées des collègues IA
   installés. Chaque collègue, ou chaque fiche du catalogue (spec 02), porte ses propositions ; sans
   elles, trois propositions générales qui ne demandent aucune application. Les propositions du projet
   d'origine disparaissent.
4. **La carte expliquée** : à la première carte de validation de la personne, une bulle explique chacun
   des choix affichés sur cette carte (cinq, ou deux sur une carte fermée). La bulle ne s'affiche
   qu'une fois et se ferme au clavier.
5. **Découvrir** : un menu qui rejoue chaque étape, à la demande.
6. **Retrait** de l'entrée « Escouade pour les organisations » et du lien vers l'édition commerciale,
   si la PR de ménage ([#57](https://github.com/wevalue-consulting/escouade/pull/57)) ne l'a pas déjà
   fait.

Contraintes :

- Tout en français, selon le glossaire de `docs/souverainete/glossaire-interface.md`.
- Rien de bloquant : chaque étape a un bouton « Passer ».
- Accessible (RGAA) : chaque étape se fait au clavier, la bulle est lue par un lecteur d'écran, et
  l'animation s'arrête sous `prefers-reduced-motion`, comme les têtes des collègues IA aujourd'hui.

## Autres voies écartées

1. **Une visite guidée qui surligne l'interface élément par élément.** Écartée : longue, fragile à
   chaque changement d'écran, difficile à rendre accessible, et contraire aux trois clics.
2. **Une vidéo de présentation.** Écartée : elle n'apprend pas la carte de validation, qui est le point
   à comprendre, et demande des sous-titres et une transcription à tenir à jour.
3. **Garder les propositions de départ du projet d'origine.** Écartée : elles parlent de Hacker News et
   de Google Maps, et demandent un navigateur qu'une administration peut ne pas ouvrir.
4. **Expliquer la carte de validation dès l'accueil, sur une carte factice.** Écartée : une carte vue
   hors contexte ne s'apprend pas ; la vraie carte, à la première écriture, est le bon moment.

## Risques et mesures

| Risque | Mesure |
|---|---|
| La première écriture guidée touche une vraie donnée de l'administration. | Les propositions qui écrivent visent un document de la personne, pas un document partagé ; la bulle est affichée avant le choix, et « Refuser » ne coûte rien. |
| La bulle habitue à cliquer « Toujours ici ». | La bulle dit ce que fait chaque choix, sans en recommander un, et rappelle que « Refuser » est sans conséquence. |
| Une proposition vise un collègue dont l'application n'est pas connectée. | Ne proposer que des tâches dont les outils sont disponibles pour la personne. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`. |

## Questions ouvertes

1. « Vigilance renforcée » par défaut : réglage du déploiement, ou toujours activée ? Proposition :
   réglage du déploiement, activé dans le paquet par défaut d'une administration, laissé désactivé
   pour l'instance WeValue.
2. Que propose la conversation de départ quand aucun collègue n'a de propositions ? Proposition : trois
   tâches générales sur un texte collé par la personne (résumer, reformuler, extraire les dates), sans
   application.

## Terminé quand

- Une personne nouvelle arrive dans la conversation de départ en trois clics au plus, test à l'appui.
- La conversation de départ montre trois propositions tirées des collègues IA installés, le chef
  d'équipe en premier, et aucune proposition du projet d'origine.
- La première carte de validation de la personne affiche la bulle qui explique chacun de ses choix,
  test à l'appui.
- Le menu « Découvrir » rejoue chaque étape.
- Chaque étape se fait au clavier, et une vérification automatique d'accessibilité passe sur chacune.
- L'entrée « Escouade pour les organisations » et le lien vers l'édition commerciale ont disparu.
- Page du guide `docs/guide/agents.md` à jour.

## Découpage en issues

1. Parcours de première connexion : Bienvenue, Votre équipe, propositions de départ, carte expliquée,
   retrait de l'entrée commerciale (v1).
2. Menu « Découvrir » (v1).
