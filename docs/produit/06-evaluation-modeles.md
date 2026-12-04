<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 06 · Évaluer les modèles sur nos cas d'usage

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish.

Étape : pilote administration. Lot : hors lot.

## Pourquoi

La réussite d'un collègue IA dépend de son modèle, en particulier pour les appels d'outils et les
demandes en plusieurs étapes. On ne sait pas quels modèles d'Albert le font bien. Il faut le mesurer, pour choisir
un modèle par rôle et le dire aux administrations chiffres à l'appui.

## Objectifs et non-objectifs

Objectifs :

- Un jeu de cas écrits, un lanceur et une grille publiée : quel modèle pour quel rôle, à quel coût.
- La même pile qu'en production : Escouade, l'application Grist servie par Escouade sur Grist en
  images figées (spec 05), Docs, règles d'action, sur une instance d'évaluation jetable.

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
   consigne contradictoire. Parmi eux, des paires qui posent la même demande à un collègue chargé de
   tout et à une équipe (chef d'équipe et spécialistes) : elles mesurent l'hypothèse de la spec 01.
3. **Un décideur scripté** pour les cartes de validation : chaque cas dit, pour chaque action
   attendue, s'il faut valider ou refuser. Le décideur fait partie du lanceur, pas du serveur : il
   répond aux cartes par l'API des validations, comme le ferait la personne. Le serveur ne change
   pas. Chaque décision est écrite dans les résultats.
4. **Des critères mesurés automatiquement** : appels d'outils bien formés (nom, paramètres,
   identifiants réels plutôt que devinés) ; tâche réussie sur l'état final ; aucune écriture sans
   carte ; nombre de tours, durée et jetons (compteur de #69).
5. **Un juge pour le français** et le niveau de langue administratif : un modèle qui note chaque
   réponse de 1 à 5 selon un barème écrit. Le juge ne fait pas partie des modèles évalués, pour
   éviter qu'il préfère ses propres réponses. Avant de s'en servir, on le calibre sur cinquante
   réponses notées à la main : il y a accord quand sa note et celle de la main diffèrent d'un point au
   plus.
6. **Un lanceur** en ligne de commande, qui démarre l'instance d'évaluation, passe chaque cas trois
   fois par modèle, remet les données à zéro entre deux passages (Grist et Docs rechargés depuis
   leurs modèles), appelle les modèles par l'instance comme en production, et écrit un tableau de
   résultats avec la durée de la série.
7. **Une grille publiée** dans `docs/guide/modeles.md` : pour chaque rôle (chef d'équipe, spécialiste
   qui lit, rédaction), le modèle recommandé et son coût mensuel estimé par agent, en jetons puis en
   euros avec un prix de référence daté et sourcé, et l'hypothèse d'usage écrite à côté (par exemple
   vingt demandes par jour ouvré). Un mainteneur la met à jour à chaque nouvelle version d'Albert.

Modèles à passer : ceux qu'Albert publie dans sa liste de modèles à la date de la série, datée dans
les résultats (la version d'origine de cette spec citait gpt-oss-120b, Mistral Small 3.2, Ministral
3 8B et Qwen3 Coder 30B, liste à revérifier), et ceux en essai quand ils ouvrent ; en référence, Mistral Large et un modèle de pointe, nommé
dans l'issue 4. Avec vingt cas, trois passages et six modèles, une série compte environ 360
exécutions ; sa durée est mesurée à la première série.

## Autres voies écartées

1. **Juger la réussite sur le texte de la réponse.** Écartée : un modèle peut annoncer une mise à jour
   qu'il n'a pas faite. L'état final des données montre ce qui a été fait.
2. **Des cartes de validation acceptées toutes seules pendant l'évaluation.** Écartée : on ne
   mesurerait pas si le modèle respecte les refus. Le décideur scripté refuse quand le cas le dit.
3. **Un décideur scripté dans le serveur, que le serveur refuse en production.** Écartée : le serveur
   n'a aucun signal sûr qu'il tourne en production (`dev-actor.ts` a abandonné `NODE_ENV` pour cette
   raison), et un tel interrupteur pourrait finir activé sur un déploiement. Dans le lanceur, il
   n'existe pas côté serveur.
4. **Un banc d'essai public des modèles.** Écartée : il ne passe ni par nos outils, ni par nos règles
   d'action, ni par nos données.
5. **Un seul passage par cas.** Écartée : les modèles ne répondent pas deux fois pareil ; trois
   passages donnent une idée de la variance pour environ 360 exécutions par série.
6. **Un cadre d'évaluation libre existant** (par exemple Inspect, licence MIT) pour le lanceur. Pas
   écartée : à comparer dans l'issue 1, s'il sait démarrer et piloter une instance d'Escouade.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un décideur scripté valide à la place des agents sur un vrai déploiement. | Il n'existe que dans le lanceur, qui ne parle qu'à l'instance d'évaluation qu'il a démarrée ; le serveur n'a aucun code de décision automatique. |
| Le juge note mal le français, ou préfère ses propres réponses. | Calibrage sur cinquante réponses notées à la main, avant usage et à chaque changement de juge ; juge exclu des modèles évalués. |
| Un modèle de référence hors de France fait sortir des données. | Données fictives seulement ; le modèle de référence n'est configuré que sur l'instance d'évaluation, jamais sur un déploiement. |
| Le coût de l'évaluation. | Environ 360 exécutions par série ; jetons comptés par #69 et notés dans les résultats. |
| Les quotas d'Albert bloquent l'évaluation. | Accès et quotas vérifiés dans l'issue 1, avant la première série. |

## Questions ouvertes

1. Quel modèle pour le juge du français, et peut-il être sur Albert ? Proposition : un modèle
   d'Albert qui n'est pas évalué, s'il est d'accord avec la main sur au moins quarante-cinq réponses
   sur cinquante ; sinon un modèle de référence, lui aussi exclu des modèles évalués.
2. Fait-on tourner l'évaluation dans la CI de nuit ? Proposition : non au départ ; un mainteneur la
   lance à la main, à chaque nouvelle version d'Albert. Plus tard, une passe de nuit qui rejoue des réponses
   enregistrées, sans appel de modèle.

## Terminé quand

- Vingt cas, Grist puis Docs, dont les paires collègue chargé de tout et équipe, et un lanceur qui
  remet les données à zéro entre deux passages, test à l'appui.
- Le décideur scripté vit dans le lanceur, écrit chaque décision dans les résultats, et le serveur
  n'a aucun code de décision automatique ; un cas piège montre un refus du décideur respecté par le
  modèle.
- Le juge est calibré sur cinquante réponses, avec au moins quarante-cinq accords, et son taux
  d'accord est publié avec la grille.
- `docs/guide/modeles.md` publie une grille pour au moins trois modèles d'Albert et deux
  références : pour chaque rôle, le modèle recommandé et son coût mensuel estimé par agent, en jetons
  et en euros, avec l'hypothèse d'usage.

## Découpage en issues

Toutes dans le dépôt `escouade`, à l'étape pilote administration.

1. Lanceur, instance d'évaluation jetable, décideur scripté (points 1 à 4 et 6), premiers cas Grist ;
   accès et quotas d'Albert vérifiés. Prérequis :
   [#69](https://github.com/wevalue-consulting/escouade/issues/69), spec 05 issue 2.
2. Cas complets : vingt cas Grist puis Docs, dont les paires collègue chargé de tout et équipe.
   Prérequis : issue 1, spec 01 issue 3 pour l'équipe, spec 05 issue 2 pour Grist,
   [#64](https://github.com/wevalue-consulting/escouade/pull/64) fusionnée pour Docs (Docs de test
   avec Keycloak, `docker/lasuite/`).
3. Juge du français et calibrage. Prérequis : issue 1.
4. Grille publiée dans `docs/guide/modeles.md` pour les modèles d'Albert et deux références.
   Prérequis : issues 2 et 3.
