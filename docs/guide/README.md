<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Guide d'Escouade

Escouade donne à chaque agent public un collègue IA : il lit, cherche, rédige et remplit à sa place,
demande avant les actions sensibles et trace tout. Il est installé dans l'infrastructure de
l'administration, utilise les modèles d'Albert et la connexion ProConnect.

## Vue d'ensemble

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/vue-ensemble-sombre.svg">
  <img src="../assets/vue-ensemble-clair.svg" alt="Vue d'ensemble d'Escouade : l'agent public, le serveur Escouade dans l'infrastructure de l'administration, les collègues IA, les postes isolés, les outils, et deux services de l'État, Albert et ProConnect." width="100%">
</picture>

Tout tourne dans l'infrastructure du ministère, sauf les deux services de l'État : Albert pour les
modèles et ProConnect pour la connexion, et les sites qu'un administrateur ouvre aux collègues IA.

## Trois guides

Ce guide a trois parties, une par public :

| Vous êtes | Lisez |
|---|---|
| Agent : vous utilisez Escouade au quotidien | [Guide de l'agent](agents.md) |
| Administrateur, DSI : vous installez et configurez | [Guide de l'administrateur](administrateurs.md) |
| RSSI : vous évaluez et homologuez | [Guide du RSSI](rssi.md) |

L'équipe produit trouve à part comment mesurer une version : [Évaluation](evaluation.md).

## État du produit

Escouade est en cours de construction. Chaque page signale ce qui est **disponible** et ce qui est
**à venir**. Les points à venir suivent la feuille de route de
[`docs/souverainete/plan-retrait-intelligence.md`](../souverainete/plan-retrait-intelligence.md).

Points d'attention à ce stade :

- **L'interface est en français**, aux couleurs du site de présentation
  (escouade.wevalue.consulting) et avec les libellés des [maquettes](../maquettes/README.md). Les
  libellés cités dans ce guide sont ceux de l'écran. L'écran **Plugins** de l'administration
  s'appelle **Applications** depuis #197 (glossaire de l'interface), et les guides le nomment ainsi.
  Quelques messages d'erreur venus du serveur sont encore en anglais.
- **Les conversations sont conservées dans la base de l'administration** (`THREAD_STORE=postgres`,
  seul mode) : le serveur démarre sans aucun service CopilotKit, et le mode CopilotKit Intelligence
  est retiré du code.
- **ProConnect** est disponible en test : connexion, déconnexion et registre ; bouton officiel et
  essai en intégration à venir (#4). Le **thème DSFR** (réservé aux clients de l'État) est en
  cours (#3).
- **Grist**, application d'Escouade, est branché en test, et s'installe en images figées
  ([`docs/grist.md`](../grist.md)) ; **Microsoft 365** (sans envoi de courriel), **Notion** et
  **Docs** sont branchés en test, avec le compte de chaque personne ; la messagerie **IMAP et
  SMTP** est branchée en test, avec l'accès de chaque personne dans le coffre et chaque envoi soumis
  à sa validation ; **Fichiers** (La Suite) est branché en test, avec le compte de chaque personne et
  chaque dépôt soumis à sa validation. **Tchap** est prévu, pas livré.

## Règle de mise à jour

Chaque fonction livrée met à jour la page du guide qui la concerne, dans le même commit. Une fonction
sans page n'est pas terminée.
