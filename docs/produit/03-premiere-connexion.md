<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 03 · La première connexion

Statut : validée (Yacine, 4 décembre 2026). Étape : v1. Lot : hors lot.

## Pourquoi

Un agent public qui arrive sur Escouade doit comprendre en une minute ce que fait un collègue IA, ce
qui lui sera toujours demandé avant d'agir, et réussir une première tâche. Sinon il ne revient pas.

## Ce qui existe déjà (OpenBot)

- **Un parcours d'accueil** (`app/src/routes/_authed/onboarding.tsx`) : « trois clics au plus avant
  l'application » ; accueil avec une animation et le choix « le collègue IA demande avant de
  modifier », puis le nom. Le reste attend l'application : liste de mise en route dans Paramètres,
  connexion des applications quand un collègue en a besoin, notifications après la première tâche.
- **Une visite de démarrage** : une conversation de départ créée une fois par personne
  (`starterTourChannelId`).
- Une étape « OpenBot for Business » pour une personne seule : à retirer.

On garde le principe des trois clics et on change le contenu.

## Ce qu'on veut

1. **Accueil** : ce qu'est un collègue IA en une phrase, et ce qui est toujours demandé avant d'agir
   (envoyer, supprimer, publier, payer). Le choix « demande aussi avant toute modification » reste,
   activé par défaut pour un agent public.
2. **Rencontrer son équipe** : les collègues IA de l'administration, avec leur avatar et leur rôle en
   une ligne. Le chef d'équipe en premier.
3. **Première tâche guidée**, dans la conversation de départ : trois propositions cliquables adaptées
   aux collègues installés (« Résume ce document », « Où en est le dossier X dans le suivi ? »). La
   première écriture déclenche une vraie carte de validation, avec une bulle qui explique les quatre
   choix.
4. **Plus tard, à la demande** : un menu « Découvrir » qui rejoue chaque étape.

## Contraintes

- Tout en français, glossaire de `docs/souverainete/glossaire-interface.md` : l'agent est la
  personne, l'IA est un collègue IA.
- Rien de bloquant : on peut passer chaque étape.
- Accessible (RGAA) : chaque étape au clavier, l'animation peut être coupée.

## Terminé quand

- Une personne nouvelle arrive dans la conversation de départ en trois clics au plus.
- La première écriture de la visite affiche la carte de validation expliquée.
- L'étape « OpenBot for Business » a disparu.
- Page du guide agents à jour.
