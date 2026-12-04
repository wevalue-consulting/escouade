# Documentation d'Escouade

Commencer par le [README](../README.md) puis le [guide](guide/README.md).

## Guide

- [Présentation](guide/README.md) : ce que fait Escouade, vue d'ensemble.
- [Guide de l'agent](guide/agents.md) : travailler avec un collègue IA, valider ses actions.
- [Guide de l'administrateur](guide/administrateurs.md) : installer, brancher Albert et ProConnect,
  écrire les règles.
- [Guide du RSSI](guide/rssi.md) : flux sortants, registre d'audit, frontières de sécurité.

## Référence

- [Architecture](architecture.md) : services, ports, gouvernance des actions, postes, collègues IA,
  frontières de sécurité.
- [Configuration](configuration.md) : variables d'environnement et paquet de configuration.
- [Validations](approvals.md) : actions soumises à l'accord de l'agent, ordre de décision, réglages de
  l'administrateur.
- [Collègues IA](coworkers.md) : profils, rôle permanent, visibilité, agents AG-UI externes.
- [Routines](routines.md) : tâches programmées, planificateur, au nom de qui elles s'exécutent.
- [Recherche sur le web public](web-research.md) : fournisseurs hérités, désactivés par défaut.
- [Déploiement](deployment.md) : conteneur, dimensionnement, migrations, plateformes.
- [Kubernetes](../charts/openbot/README.md) : chart Helm (documentation d'origine, en anglais).
- [Développement](development.md) : installation locale, migrations, contrôles qualité.
- [Télémétrie](TELEMETRY.md) : aucune ; ce qui a été retiré.

## Souveraineté

- [Plan de retrait d'Intelligence](souverainete/plan-retrait-intelligence.md) : état du fork, couplage à
  CopilotKit Intelligence, lots.
- [Brief pour Claude Code](souverainete/brief-claude-code.md) : prochaines tâches de développement.

## Études

- [Fonctionnalités du cœur](etudes/2026-12-fonctionnalites-coeur.md) : ce qu'on pourrait ajouter aux
  collègues IA, comparé aux outils de 2026 et aux besoins d'un cabinet et d'une administration. Base
  de discussion, décembre 2026.

## Sécurité

- [Revue de l'amont v1.0.3](securite/constats-amont-v1.0.3.md) : failles héritées d'OpenBot v1.0.3,
  par gravité, avec leur état dans Escouade.
- [Veille de l'amont après v1.0.3](securite/amont-apres-v1.0.3.md) : versions et commits publiés
  depuis, à reprendre ou à ignorer.

## Documentation d'origine d'OpenBot

[amont-openbot/](amont-openbot/README.md) conserve, en anglais, la documentation d'OpenBot qui ne
s'applique pas à Escouade : application de bureau, édition personnelle, processus de publication de
CopilotKit, courtiers de connecteurs, apprentissage automatique, référence complète de configuration.

Aucune valeur d'identifiant, donnée d'usager, transcription ou note locale ne doit figurer dans la
documentation.
