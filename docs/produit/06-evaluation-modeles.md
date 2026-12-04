<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 06 · Évaluer les modèles sur nos cas d'usage

Statut : validée (Yacine, 4 décembre 2026). Étape : pilote administration. Lot : hors lot.

## Pourquoi

Un collègue IA vaut ce que vaut son modèle, surtout pour les appels d'outils et les chaînes longues.
On ne sait pas encore quels modèles d'Albert tiennent la route en agentique : la page des modèles ne
le dit pas. Il faut le mesurer, pour choisir un modèle par collègue et le dire aux clients chiffres à
l'appui.

## Ce qu'on veut

1. **Un jeu de cas** (`eval/cas/`) : chaque cas est une demande d'agent, l'équipe de collègues, les
   données fictives (Grist, Docs) et ce qui est attendu. Vingt cas pour commencer, tirés des fiches
   du catalogue (spec 02), plus des cas pièges : une écriture qui doit être refusée, une donnée
   absente, une consigne contradictoire.
2. **Des critères mesurés automatiquement** :
   - appels d'outils bien formés (nom, paramètres, identifiants réels plutôt que devinés) ;
   - tâche réussie (vérifiée sur l'état final de Grist ou Docs, pas sur le texte) ;
   - validations respectées (aucune écriture sans carte) ;
   - français correct et registre administratif (noté par un modèle juge, avec une grille) ;
   - nombre de tours, latence et coût.
3. **Un lanceur** : `bun eval --modele <id> --cas <dossier>`, qui passe par la même pile qu'en
   production (Escouade, serveurs MCP, règles d'action) et écrit un tableau de résultats.
4. **Une grille publiée** dans `docs/guide/` : quel modèle pour quel rôle (chef d'équipe, spécialiste
   de lecture, rédaction), mise à jour à chaque nouvelle version d'Albert.

## Modèles à passer

Albert : gpt-oss-120b, Mistral Small 3.2, Ministral 3 8B, Qwen3 Coder 30B, et les modèles en test
quand ils sont ouverts. En référence : Mistral Large et un modèle de pointe, via OpenRouter, pour
situer l'écart.

## Questions ouvertes

1. Le juge du français : quel modèle, et peut-il être sur Albert ?
2. Fait-on tourner l'évaluation dans la CI de nuit ? Coût à estimer.

## Terminé quand

- Vingt cas, un lanceur, et une grille pour au moins trois modèles Albert et une référence.
- La grille dit, pour chaque rôle, le modèle recommandé et son coût mensuel estimé par agent.
