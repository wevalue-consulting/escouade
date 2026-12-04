<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 03 · La première connexion

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish.

Étape : v1. Lot : hors lot.

## Pourquoi

Un agent qui arrive sur Escouade doit comprendre en une minute ce que fait un collègue IA, ce qui lui
sera toujours demandé avant d'agir, et réussir une première tâche.

## Objectifs et non-objectifs

Objectifs :

- Arriver dans la conversation de départ en trois clics au plus.
- Y trouver des propositions de première tâche qui parlent des collègues IA installés.
- Comprendre la carte de validation sur la première vraie carte qui s'affiche.
- Revoir ces explications plus tard, sans les subir à chaque connexion.

Non-objectifs :

- Un tutoriel obligatoire : chaque étape se passe.
- Une visite qui surligne l'interface élément par élément.
- Une première tâche qui écrit dans des données partagées.

## Ce qui existe déjà

- **Le parcours d'accueil** (`app/src/routes/_authed/onboarding.tsx`) : une étape Bienvenue, avec une
  animation, la phrase de ce que les collègues IA demandent toujours (« avant de supprimer,
  d'envoyer, de partager, de publier ou de payer », `app/src/components/approvals/ask-first-copy.ts`)
  et l'interrupteur « Vigilance renforcée » (une validation avant toute modification) ; puis une
  étape Nom, sautée quand le nom est déjà connu. Après ces deux étapes, la personne arrive dans
  l'application.
- **La conversation de départ** : créée une fois par personne (`starterTourChannelId`), avec des
  propositions cliquables (`app/src/components/starter-tour/suggestions.ts`). Leur contenu vient du
  projet d'origine : un graphique de Hacker News, une visite de Google Maps.
- **La carte de validation** (`app/src/components/approvals/inline-approval.tsx`) : cinq choix,
  « Autoriser une fois », « Pour cette conversation », « Toujours ici », « Refuser » et « Je l'ai fait
  moi-même ». Chaque choix a déjà sa phrase (`CHOICE_WORDS`) : « Toujours ici », par exemple, dit
  « Le collègue IA le fait maintenant, puis ici sans demander à l'avenir ». Une carte fermée, pour les
  actions les plus sensibles, n'en propose que deux.
- **L'entrée « Escouade pour les organisations »** dans la barre de navigation (dialogue
  `team-features`, « OpenBot for Business » dans le projet d'origine), et le lien vers l'édition
  commerciale de l'amont sur la page d'accueil (`business-link.tsx`). Elles présentent une offre
  qu'Escouade n'a pas.

## Ce qu'on ajoute

1. **Bienvenue** : une phrase sur ce qu'est un collègue IA, en plus de ce qui existe. Le défaut de
   « Vigilance renforcée » devient un réglage du déploiement (une variable d'environnement), que la
   personne peut toujours changer.
2. **Vos collègues IA** : une étape qui présente les collègues IA de l'administration, avec leur avatar et
   leur rôle en une ligne, le chef d'équipe en premier. Son bouton mène à la conversation de départ.
   Avec Bienvenue et Nom, cela fait trois clics au plus ; deux quand le nom est connu.
3. **Première tâche guidée** : la conversation de départ propose trois tâches tirées des collègues IA
   installés. Un collègue porte jusqu'à trois propositions, écrites dans le paquet de l'instance (le
   format s'étend pour cela, dans l'issue de ce parcours) ; une fiche du catalogue apporte les
   siennes (spec 02, pilote). Sans propositions, trois tâches générales qui ne demandent aucune
   application. Les propositions de départ ne font que lire : une première tâche n'écrit jamais dans
   des données partagées. Les propositions du projet d'origine disparaissent.
4. **La carte expliquée** : à la première carte de validation de la personne, quelle que soit la
   demande qui l'ouvre, une bulle explique chacun des choix affichés sur cette carte (cinq, ou deux
   sur une carte fermée) et ce qu'il autorise, en reprenant les phrases de `CHOICE_WORDS`. La bulle ne s'affiche qu'une fois et se ferme au
   clavier.
5. **Découvrir** : une entrée du menu d'aide qui rejoue Bienvenue, Vos collègues IA et la bulle de la
   carte, à la demande.
6. **Retrait** de l'entrée « Escouade pour les organisations » et du lien vers l'édition commerciale,
   si la PR de ménage ([#57](https://github.com/wevalue-consulting/escouade/pull/57), ouverte le
   4 décembre 2026) ne l'a pas déjà fait.

Contraintes :

- Tout en français, selon le glossaire de `docs/souverainete/glossaire-interface.md`.
- Rien de bloquant : chaque étape a un bouton « Passer ».
- Accessible (RGAA, le référentiel d'accessibilité des services publics) : chaque étape se fait au clavier, la bulle est lue par un lecteur d'écran, et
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
| La première carte touche une vraie donnée de l'administration. | Les propositions de départ ne font que lire ; la bulle s'affiche avant le choix, et « Refuser » ne coûte rien. |
| La bulle habitue à cliquer « Toujours ici ». | La bulle dit ce que fait chaque choix, sans en recommander un, et rappelle que « Refuser » est sans conséquence. |
| Une proposition vise un collègue dont l'application n'est pas connectée. | Ne proposer que des tâches dont les outils sont disponibles pour la personne. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`. |

## Questions ouvertes

1. Avec quelle valeur le défaut de « Vigilance renforcée » (point 1) est-il livré ? Proposition :
   activé dans le profil `.env.souverain.example` d'une administration, désactivé pour l'instance
   WeValue.
2. Quelles tâches générales quand aucun collègue n'a de propositions (point 3) ? Proposition : trois
   tâches sur un texte collé par la personne (résumer, reformuler, extraire les dates), sans
   application.

## Terminé quand

- Une personne nouvelle arrive dans la conversation de départ en trois clics au plus, test à l'appui.
- Bienvenue dit ce qu'est un collègue IA, et « Vigilance renforcée » y est activée ou non selon le
  réglage du déploiement, test à l'appui.
- L'étape « Vos collègues IA » présente les collègues installés, le chef d'équipe en premier, test à
  l'appui.
- La conversation de départ montre trois propositions tirées des collègues IA installés, qui ne font
  que lire et dont les outils sont disponibles pour la personne ; sans propositions, les trois
  tâches générales ; aucune proposition du projet d'origine, test à l'appui.
- La première carte de validation de la personne affiche la bulle qui explique chacun de ses choix,
  une seule fois, test à l'appui.
- Chaque étape a un bouton « Passer », test à l'appui.
- L'entrée « Découvrir » rejoue Bienvenue, Vos collègues IA et la bulle de la carte, démonstration
  enregistrée.
- Chaque étape se fait au clavier, l'animation s'arrête sous `prefers-reduced-motion`, et une
  vérification automatique d'accessibilité passe sur chacune.
- L'entrée « Escouade pour les organisations » et le lien vers l'édition commerciale ont disparu,
  test à l'appui.
- Page du guide `docs/guide/agents.md` à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`.

1. Parcours de première connexion : Bienvenue, défaut de « Vigilance renforcée » par le déploiement,
   Vos collègues IA, propositions de départ portées par le paquet, carte expliquée, retrait de l'entrée
   commerciale (v1). Prérequis : spec 01, issues 1 et 2 (chef d'équipe à présenter).
2. Entrée « Découvrir » (v1). Prérequis : issue 1.
