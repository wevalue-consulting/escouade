<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 06 · Évaluer les modèles sur nos cas d'usage

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), puis selon la seconde
revue. Étape : pilote administration. Lot : hors lot.

## Pourquoi

Un collègue IA vaut ce que vaut son modèle, surtout pour les appels d'outils et les demandes en
plusieurs étapes. On ne sait pas quels modèles d'Albert le font bien. Il faut le mesurer, pour choisir
un modèle par rôle et le dire aux administrations chiffres à l'appui.

## Objectifs et non-objectifs

Objectifs :

- Un jeu de cas écrits, un lanceur et une grille : quel modèle pour quel rôle, à quel coût.
- La même pile qu'en production : Escouade, applications, règles d'action, sur une instance
  d'évaluation jetable.

Non-objectifs :

- Mesurer l'usage réel des agents : c'est l'objet de l'idée 7 de l'étude des fonctionnalités
  ([#62](https://github.com/wevalue-consulting/escouade/pull/62)), qui complète celle-ci et partage
  le compteur de jetons.
- Un classement général des modèles hors de nos cas.

## Ce qui existe déjà

- **Un modèle par collègue IA**, choisi par l'administrateur, et la liste blanche des modèles par la
  configuration (`MODEL_ALLOWLIST`, [#49](https://github.com/wevalue-consulting/escouade/pull/49)).
- **Les fournisseurs** : Albert dans le profil `.env.souverain.example`, Mistral en direct
  ([#53](https://github.com/wevalue-consulting/escouade/pull/53)).
- **Des modèles simulés** dans les tests du serveur, qui rejouent des réponses écrites.
- **Rien ne compte les jetons** : `model_usage` n'enregistre que le modèle d'une exécution. Le
  compteur est l'objet de [#69](https://github.com/wevalue-consulting/escouade/issues/69).
- **La carte de validation** arrête toute écriture jusqu'à la réponse d'une personne, qui répond par
  l'API des validations (`POST /api/approvals/:id/decision`, `server/src/approvals/routes.ts`).
- **Le mode un seul administrateur** (`server/src/auth/dev-actor.ts`) démarre une instance sans
  fournisseur d'identité.

## Ce qu'on ajoute

1. **Une instance d'évaluation jetable**, lancée par le lanceur pour une série de passages : sa base,
   ses données fictives, Grist et Docs de test, le mode un seul administrateur, aucune donnée réelle.
   Elle est détruite à la fin de la série. Ce n'est jamais un déploiement.
2. **Un jeu de cas** dans le dépôt. Un cas donne la demande de l'agent, l'équipe de collègues IA, les
   données fictives de départ et ce qui est attendu, vérifié sur l'état final des données, pas sur le
   texte. On commence par des cas Grist seuls, tirés des fiches écrites pour le catalogue (spec 02 ;
   elles n'entrent au catalogue livré qu'après avoir passé leurs cas), puis Docs.
   Vingt cas, dont des cas pièges : une écriture qui doit être refusée, une donnée absente, une
   consigne contradictoire.
3. **Un décideur scripté** pour les cartes de validation : chaque cas dit, pour chaque action
   attendue, s'il faut valider ou refuser. Le décideur fait partie du lanceur, pas du serveur : il
   répond aux cartes par l'API des validations, comme le ferait la personne. Le serveur ne change
   pas. Chaque décision est écrite dans les résultats.
4. **Des critères mesurés automatiquement** : appels d'outils bien formés (nom, paramètres,
   identifiants réels plutôt que devinés) ; tâche réussie sur l'état final ; aucune écriture sans
   carte ; nombre de tours, durée et jetons (compteur de #69).
5. **Un juge pour le français** et le niveau de langue administratif : un modèle qui note chaque réponse sur
   une grille écrite. Avant de s'en servir, on le calibre sur vingt réponses notées à la main.
6. **Un lanceur** en ligne de commande, qui démarre l'instance d'évaluation, passe chaque cas trois
   fois par modèle, remet les données de Grist et Docs à zéro entre deux passages, appelle les modèles
   par l'instance comme en production, et écrit un tableau de résultats.
7. **Une grille publiée** dans `docs/guide/` : pour chaque rôle (chef d'équipe, spécialiste qui lit,
   rédaction), le modèle recommandé et son coût mensuel estimé par agent, avec l'hypothèse d'usage
   écrite à côté (par exemple vingt demandes par jour ouvré). Mise à jour à chaque nouvelle version
   d'Albert.

Modèles à passer : ceux d'Albert (gpt-oss-120b, Mistral Small 3.2, Ministral 3 8B, Qwen3 Coder 30B,
et les modèles en essai quand ils ouvrent) ; en référence, Mistral Large et un modèle de pointe pour
situer l'écart. Avant de commencer, vérifier l'accès à Albert et ses quotas pour cet usage.

## Autres voies écartées

1. **Juger la réussite sur le texte de la réponse.** Écartée : un modèle peut annoncer une mise à jour
   qu'il n'a pas faite. L'état final des données ne ment pas.
2. **Des cartes de validation acceptées toutes seules pendant l'évaluation.** Écartée : on ne
   mesurerait pas si le modèle respecte les refus. Le décideur scripté refuse quand le cas le dit.
3. **Un décideur scripté dans le serveur, que le serveur refuse en production.** Écartée : le serveur
   n'a aucun signal sûr qu'il tourne en production, et un tel interrupteur pourrait finir activé sur
   un déploiement. Dans le lanceur, il n'existe pas côté serveur.
4. **Un banc d'essai public des modèles.** Écartée : il ne passe ni par nos outils, ni par nos règles
   d'action, ni par nos données.
5. **Un seul passage par cas.** Écartée : les modèles ne répondent pas deux fois pareil ; trois
   passages donnent une idée de la variance pour un coût encore raisonnable.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un décideur scripté valide à la place des agents sur un vrai déploiement. | Il n'existe que dans le lanceur, qui ne parle qu'à l'instance d'évaluation qu'il a démarrée ; le serveur n'a aucun code de décision automatique. |
| Le juge note mal le français. | Calibrage sur vingt réponses notées à la main, avant usage et à chaque changement de juge. |
| Un modèle de référence hors de France fait sortir des données. | Données fictives seulement ; le modèle de référence n'est configuré que sur l'instance d'évaluation, jamais sur un déploiement. |
| Le coût de l'évaluation. | Vingt cas, trois passages, quelques modèles ; jetons comptés par #69 et notés dans les résultats. |
| Les quotas d'Albert bloquent l'évaluation. | Vérifiés avant de commencer. |

## Questions ouvertes

1. Quel modèle pour le juge du français, et peut-il être sur Albert ? Proposition : le plus fort des
   modèles d'Albert, s'il s'accorde avec les notes données à la main sur au moins seize réponses sur
   vingt ; sinon le modèle de référence.
2. Fait-on tourner l'évaluation dans la CI de nuit ? Proposition : non au départ ; on la lance à la
   main, à chaque nouvelle version d'Albert. Plus tard, une passe de nuit qui rejoue des réponses
   enregistrées, sans appel de modèle.

## Terminé quand

- Vingt cas, un lanceur, et une grille pour au moins trois modèles d'Albert et une référence.
- La grille dit, pour chaque rôle, le modèle recommandé et son coût mensuel estimé par agent, avec
  l'hypothèse d'usage.
- Le décideur scripté vit dans le lanceur, et le serveur n'a aucun code de décision automatique ; un
  cas piège montre un refus du décideur respecté par le modèle.
- Le juge est calibré, et son taux d'accord est publié avec la grille.

## Découpage en issues

Prérequis : [#69](https://github.com/wevalue-consulting/escouade/issues/69), compteur de jetons.

1. Lanceur, instance d'évaluation jetable, décideur scripté et premiers cas Grist (pilote
   administration).
2. Juge du français et calibrage (pilote administration).
3. Grille publiée pour les modèles d'Albert et une référence (pilote administration).
