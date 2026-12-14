<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Le cap d'Escouade

Ce qu'on construit, pour qui, et ce qui compte maintenant. Chaque session le lit avant de prendre une
carte (`CLAUDE.md`). Il ne change que par une décision écrite dans le
[journal des décisions](decisions.md). Il prime sur [`v1.md`](v1.md), qui garde l'historique de la v1.

Cap posé le 14 décembre 2026 (décisions D1 à D11 du journal).

## En cinq lignes

1. **Pour qui.** L'agent public. Pour commencer, les premiers utilisateurs sont les Valuers,
   sur la première instance, pour leur propre travail.
2. **Le problème.** Relier réunions, documents et tableaux se fait à la main. Les IA grand public
   n'ont ni le droit ni l'accès pour le faire dans les outils de l'État.
3. **La promesse.** Des collègues IA qui font ces tâches de bout en bout dans les outils du service
   (La Suite numérique, Grist, messagerie), sur un modèle souverain, avec une validation avant toute
   action et une trace de tout.
4. **Ce qu'Escouade n'est pas.** Un ChatGPT de l'État, un éditeur avec support, une plateforme
   hébergée pour plusieurs clients.
5. **L'indicateur.** Le nombre de parcours réussis sans aide par une vraie personne, sur son propre
   travail, chaque semaine. Un essai sur un jeu fictif, une recette ou un banc valide le
   développement ; il ne compte pas ici.

On ne repart pas de zéro sur le code : le socle (souveraineté, garde-fous, registre, connecteurs de
La Suite numérique) est ce qui distingue Escouade. Ce qui change, c'est la ligne d'arrivée : une
preuve par de vraies personnes.

## Les besoins et les paris en cours

Le travail se range par besoin : ce qu'une personne doit pouvoir faire, avec sa preuve. Chaque besoin
est une issue de type Besoin ; ses fonctions et ses tâches sont ses sous-issues (`CLAUDE.md`,
« Le Project »). Le besoin porte l'horizon : « Maintenant », « Ensuite » ou « Plus tard ». Une
session ne prend que les cartes « Maintenant », et celles du palier A. Les jalons datés se posent là
où l'équipe gère le produit, pas ici.

Un **pari** est un besoin à l'horizon « Maintenant ». Il y en a trois :

| Besoin | Preuve attendue |
|---|---|
| #1052 · Après la réunion | Trois personnes réussissent sans aide, sur leurs propres réunions, le parcours qui va de la transcription au compte rendu déposé, au courriel validé et aux échéances. |
| #1059 · Traitement par lot | Un essai sur des documents réels : vingt fichiers modifiés, copies contrôlées, originaux intacts. |
| #1348 · Un décideur public comprend en cinq minutes ce que fait Escouade | Un scénario de cinq minutes, rejouable, sur un modèle souverain : les données ouvertes de l'État, la sortie de réunion, et un accueil réduit à l'Assistant général et à deux ou trois collègues IA nommés. |

À l'horizon « Ensuite » : avant la réunion (#1053), conversion (#1056), gardien de l'information
(#1057), coordination (#1058), veille (#1060), l'agent démarre sans aide (#1349), l'agent se connecte
avec son compte de l'État (#1350), le RSSI accepte la mise en service (#1351), l'exploitant ouvre une
instance en une semaine (#1352), les données d'un service restent dans son service (#1353).

**Toujours devant** : une faille ou une perte de données (palier A), quel que soit son horizon.

## En attente d'arbitrage

- **Ce qu'on ne fait pas pendant les paris en cours** (proposé le 14 décembre 2026, journal, A1) :
  l'homologation (#12), le cloisonnement au-delà de l'existant, les specs 24 à 26, le bac à sable
  public, les têtes vivantes, et les cartes du palier D. D'ici l'arbitrage, ces cartes gardent leur
  horizon et le travail en cours sur elles continue.
- **Le paquet par défaut aligné sur le site, l'Assistant général pour le travail courant** (proposé
  par Yacine le 14 décembre 2026, journal, A2) : #1346 et #1347 en tête du Project. Félix confirme.

## Ensuite

Le premier pilote chez un client (ProConnect, cloisonnement entre services, homologation), puis le
bac à sable public. Un besoin change d'horizon par une décision du journal.

## Le Project

| Champ ou lien | Ce qu'il dit |
|---|---|
| Type d'issue | Besoin, Fonction, Tâche (ou Bug). |
| Sous-issues | Le besoin qu'une fonction sert, la fonction ou le besoin qu'une tâche sert. |
| Horizon | Quand une carte compte : « Maintenant » (les paris), « Ensuite », « Plus tard ». Il vient du besoin. |
| Palier | L'ordre dans un horizon : A (faille ou perte de données) passe devant, puis B à E. |
| Étape | L'ancien jalon (v1, pilote administration, plus tard). Lisible jusqu'à son retrait ; il ne décide plus de rien. |
| Étiquette `sans-besoin` | Une carte qui ne sert aucun besoin : horizon « Plus tard », sans être fermée. |
