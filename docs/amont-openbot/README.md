<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Documentation d'origine d'OpenBot

Ce dossier conserve, **en anglais et sans modification**, la documentation d'OpenBot v1.0.3 qui ne
s'applique pas à Escouade. Elle sert de référence pour comprendre le code hérité ; elle ne décrit pas
le fonctionnement cible d'Escouade.

| Document | Sujet | Pourquoi il n'est pas retenu |
|---|---|---|
| [configuration-reference.md](configuration-reference.md) | Référence complète des variables d'OpenBot | Remplacée par [la configuration d'Escouade](../configuration.md), limitée aux fonctions retenues. |
| [personal-edition.md](personal-edition.md) | Édition personnelle, sans connexion | Escouade cible une organisation, avec ProConnect. |
| [desktop-install.md](desktop-install.md), [desktop-updates.md](desktop-updates.md) | Application de bureau (Tauri) | Distribuée par CopilotKit ; hors périmètre. Son code (`desktop/`) a été retiré du dépôt en décembre 2026. |
| [installer-runbook.md](installer-runbook.md), [windows-signing.md](windows-signing.md), [Tauri-signing-SKILL.md](Tauri-signing-SKILL.md) | Construction et signature des installateurs | Infrastructure de publication de CopilotKit. |
| [releasing.md](releasing.md) | Publication des versions d'OpenBot | Processus de CopilotKit. Les workflows et les scripts de publication qu'elle cite ont été retirés du dépôt en décembre 2026. |
| [upstream-upgrades.md](upstream-upgrades.md), [local-updates.md](local-updates.md), [kubernetes-upgrades.md](kubernetes-upgrades.md) | Intégration des versions amont | Escouade est un fork définitif de la v1.0.3 : il n'y a plus de versions amont à intégrer. |
| [automatic-learning.md](automatic-learning.md) | Apprentissage automatique | Service de CopilotKit Intelligence, retiré. |
| [plugins/](plugins/) | Composio, Arcade, Google Drive, Notion | Services hors UE ; remplacés au lot 4 par des connecteurs hébergés dans le déploiement. |
| [testing/first-use-tour.md](testing/first-use-tour.md) | Parcours de premier usage | Notes de test d'OpenBot. |
| [telemetry-queries.sql](telemetry-queries.sql) | Requêtes PostHog | Télémétrie supprimée. |
| [assets/](assets/) | Schémas d'architecture d'OpenBot | Remplacés par les schémas Mermaid de la documentation d'Escouade. |

Le journal des versions d'origine reste à la racine, dans [CHANGELOG.md](../../CHANGELOG.md).
