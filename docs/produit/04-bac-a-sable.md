<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 04 · Un bac à sable public

Statut : validée (Yacine, 4 décembre 2026). Les questions ouvertes se tranchent avant de coder. Étape : v1. Lot : hors lot.

## Pourquoi

Le visiteur du site escouade.wevalue.consulting doit pouvoir essayer tout de suite, sans rendez-vous :
c'est le meilleur argument commercial. Idée : ouvrir une instance de démonstration à part, avec un
plafond de dépense sur le fournisseur de modèles.

## Les risques, à traiter avant d'ouvrir

1. **Le navigateur des collègues IA devient un relais anonyme.** N'importe qui pourrait faire visiter
   n'importe quel site depuis notre serveur, en notre nom. Dans le bac à sable, le navigateur est
   coupé, ou limité à une liste blanche de sites publics (service-public.fr, legifrance.gouv.fr,
   data.gouv.fr).
2. **La facture.** Plafond côté fournisseur (OpenRouter) et plafond côté Escouade : jetons par
   personne et par jour, nombre de conversations, taille des pièces jointes.
3. **Des données réelles saisies par erreur.** Bandeau permanent : « Bac à sable public, n'y mettez
   aucune donnée personnelle ni professionnelle. » Purge automatique des conversations après 24 h.
4. **Le RGPD.** Mentions d'information, durée de conservation, pas de compte nominatif si possible.
5. **Le modèle.** Un modèle hébergé hors de France sur la démo contredit le discours souverain. Le
   dire sur le bandeau, ou n'ouvrir le bac à sable qu'avec Albert ou Mistral.

## Ce qu'on veut

- **Une instance à part** (`demo.escouade.wevalue.consulting`), jamais l'instance WeValue : une base
  et des secrets séparés.
- **L'accès** : un lien « Essayer » sur le site, qui crée un compte jetable valable 24 h. Pas d'e-mail
  demandé. Une protection contre les robots sans service tiers (preuve de travail, pas de reCAPTCHA).
- **Des données fictives** : une préfecture imaginaire, un Grist de suivi de subventions, quelques
  documents Docs, l'équipe du catalogue (spec 02) déjà installée.
- **Les plafonds** : variables `SANDBOX_TOKENS_PER_DAY`, `SANDBOX_MAX_CONVERSATIONS`,
  `SANDBOX_TTL_HOURS`, tous obligatoires quand `OPENBOT_SANDBOX=true`.
- **La purge** : une tâche nocturne supprime comptes, conversations et fichiers expirés, et remet les
  données fictives à zéro.

## Questions ouvertes

1. Ouvre-t-on avant ou après l'instance WeValue (v1) ? Proposition : après, une fois le parcours de
   la spec 03 en place.
2. Quel modèle pour la démo, compte tenu du point 5 ?
3. Garde-t-on le navigateur, sur liste blanche, ou le coupe-t-on ?

## Terminé quand

- Un visiteur essaie sans créer de compte nominatif, et son compte disparaît au bout de 24 h.
- Le navigateur refuse tout site hors liste blanche, test à l'appui.
- Un visiteur qui dépasse son quota reçoit une phrase claire, pas une erreur.
- Mentions légales et RGPD publiées.
