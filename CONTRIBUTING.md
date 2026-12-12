<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Contribuer à Escouade

Une erreur dans le guide, un comportement inattendu ou une idée d’amélioration peuvent faire
l’objet d’une contribution. Merci de respecter le [code de conduite](CODE_OF_CONDUCT.md).

**Une faille possible, même sans certitude ?** Utilisez le [canal privé](SECURITY.md) avant
de publier un ticket, une branche ou une demande de fusion.

## Choisir un sujet

1. Cherchez dans les [tickets](https://github.com/wevalue-consulting/escouade/issues) et
   [demandes de fusion](https://github.com/wevalue-consulting/escouade/pulls), y compris les sujets clos.
2. Si un ticket existe, indiquez en commentaire ce que vous souhaitez faire et coordonnez-vous
   avec les personnes déjà engagées. Si aucun ticket ne couvre le sujet,
   [ouvrez-en un](https://github.com/wevalue-consulting/escouade/issues/new/choose).
   Pour un changement important, discutez d’abord du besoin et de la manière de le vérifier.
3. Créez une copie du dépôt sur GitHub (*Fork*), clonez votre copie et créez une branche à
   partir de la version actuelle de `main`. Pour une correction de texte, l’éditeur de GitHub
   permet aussi de proposer directement une modification.

## Vérifier son changement

Pour la documentation, relisez le rendu et ouvrez les liens modifiés. Pour le code, la
[procédure de développement](docs/development.md) décrit les services, les migrations et la
base de test dédiée. Utilisez des données fictives. Pour commencer comme dans la
[CI](.github/workflows/ci.yml), depuis la racine avec Bun 1.4.3, exécutez les commandes suivantes sans clé de modèle.

```sh
bun install --frozen-lockfile
(cd agent-computer && bun install --frozen-lockfile)
(cd supervisor && bun install --frozen-lockfile)
(cd docker/judilibre && bun install --frozen-lockfile)
bun run format:check
bun run lint
```

- Ajoutez un test pour tout changement de comportement et lancez les tests concernés.
  Indiquez les contrôles que vous n’avez pas pu exécuter. Utilisez une base dédiée pour
  les tests d’intégration.
- Gardez les appels externes soumis à une autorisation explicite. Pour une action,
  vérifiez les droits côté serveur et conservez la trace de la décision, y compris d’un refus.
- Rédigez la documentation en français et mettez à jour le [guide](docs/guide/README.md)
  avec la fonctionnalité.
- Si le déploiement change, ajoutez une [entrée de journal](changelog.d/README.md)
  dans `changelog.d/<numéro du ticket>.md` puis lancez `bun scripts/changelog.ts --verifier`.
- Vérifiez la [licence et les mentions d’origine](LICENCE.md) des fichiers que vous apportez.

## Proposer la modification

Relisez le diff, y compris les fichiers ajoutés. Écartez les secrets, les journaux bruts
et les données personnelles des commits comme des captures. Ouvrez une demande de fusion
vers `wevalue-consulting/escouade:main`. Liez le ticket, expliquez le résultat et donnez
les commandes de vérification. La CI peut attendre l’accord d’un responsable pour un fork.
Pour répondre à une revue, poussez les corrections sur la même branche.
