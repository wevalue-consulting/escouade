<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 01 · Une équipe de collègues IA : un chef d'équipe et des spécialistes

Statut : proposition, à valider par Yacine et Félix. Étape : v1. Lot : hors lot.

## Pourquoi

Un collègue IA chargé de tout finit par en oublier une partie. La bonne pratique est de créer des
collègues atomiques, chacun avec un rôle, des outils et des consignes courts, puis de les faire
travailler ensemble quand l'un a besoin de l'autre. Un collègue « chef d'équipe » reçoit la demande
de l'agent, la découpe, sollicite les spécialistes et rend une réponse unique.

Exemple : l'agent demande un point sur un dossier de subvention. Le chef d'équipe interroge
« Subventions » (Grist), « Courrier » (messagerie) et « Juridique » (textes), puis rédige la synthèse.

## Ce qui existe déjà (OpenBot)

La délégation est là et bien faite ; il s'agit de l'étendre, pas de la refaire.

- **Un outil de passage de relais** : un collègue en sollicite un autre avec une enveloppe typée,
  pas un texte libre : `task` (ce qui est demandé), `constraints` (les bornes), `expecting` (la forme
  de la réponse attendue). `server/src/agents/handoff.ts`, `handoff-tool.ts`.
- **C'est un relais, pas une consultation** : l'autre collègue répond plus tard dans la
  conversation, sous son propre nom, et celui qui a demandé ne reçoit pas la réponse. Il ne peut donc
  pas la reprendre ni en faire une synthèse.
- **Le relais peut demander une validation** : il passe par les règles d'approbation (effet
  `delegate`).
- **Un droit** : un collègue n'en sollicite un autre que si un administrateur l'y autorise (grant
  `bot`). Vérifié à chaque saut, fermé par défaut.
- **Des plafonds** : `BOT_HANDOFF_MAX_DEPTH` (défaut 1) et `BOT_HANDOFF_MAX_PER_RUN` (défaut 3). Ils
  refusent au lieu de tronquer.
- **Une file durable** : la décision est rapide et dans l'exécution ; la livraison passe par une file
  qui survit au redémarrage d'un pod (`handoff-delivery.ts`).
- **Les conversations de groupe** : plusieurs collègues dans un même canal, qui se répondent dans les
  mêmes droits et plafonds (`channels/group.ts`).
- **Le registre** : chaque saut est écrit.
- **Un refus est une réponse** : le collègue qui demande reçoit une phrase qu'il peut dire, pas une
  erreur.

## Ce qu'on ajoute

### 1. Le rôle de chef d'équipe

- Un collègue peut être marqué **chef d'équipe** sur sa page. Il a une équipe : la liste des
  collègues qu'il peut solliciter. Créer l'équipe accorde les droits `bot` correspondants, et
  seulement ceux-là.
- Ses consignes par défaut décrivent le travail de coordination : découper, solliciter, vérifier,
  synthétiser, dire ce qui manque. Il n'a pas d'outils métier par défaut : il passe par ses
  spécialistes.
- Un chef d'équipe est livré dans chaque instance (le « collègue principal », celui au béret, voir
  spec 07). Les autres sont créés par l'administrateur ou installés depuis le catalogue (spec 02).

### 2. Consulter : la réponse revient au chef d'équipe

C'est le cœur de la spec. À côté du relais, un second outil, **consulter** : même enveloppe, mêmes
droits, mêmes plafonds, mais la réponse du spécialiste revient au chef d'équipe comme résultat
d'outil, pour qu'il la vérifie et la synthétise.

- Le spécialiste travaille dans un fil à lui, rattaché à la conversation de l'agent ; il reçoit
  l'enveloppe et le contexte utile, pas toute la conversation.
- Le chef d'équipe peut consulter jusqu'à `BOT_HANDOFF_MAX_PER_RUN` spécialistes à la fois et
  reprend quand toutes les réponses sont revenues, ou quand le délai est passé, en disant lesquelles
  manquent.
- Délai par consultation : `BOT_CONSULT_TIMEOUT_SECONDS`, défaut 300. Une consultation passe par
  la même file durable que le relais, et la reprise du chef d'équipe survit à un redémarrage.
- Le relais reste disponible pour passer franchement la main à un autre collègue.

### 3. Profondeur

- On garde la profondeur 1 par défaut : agent → chef d'équipe → spécialistes, c'est déjà deux
  niveaux, et un spécialiste ne délègue pas.
- Profondeur 2 possible par configuration, pour un chef d'équipe qui sollicite un autre chef
  d'équipe. Pas plus en v1.

### 4. Ce que l'agent voit

- Dans la conversation, sous la réponse du chef d'équipe : une ligne repliable par spécialiste
  sollicité, avec son avatar, la demande envoyée (les trois champs), son statut (en cours, rendu,
  refusé, délai dépassé) et sa réponse.
- L'agent peut ouvrir l'échange d'un spécialiste en entier, en lecture.
- Pendant le travail : « Le chef d'équipe consulte Subventions et Courrier… ».

### 5. Les validations remontent à l'agent

- Si un spécialiste veut faire une action qui demande validation (écriture Grist, envoi d'un
  courrier), la carte de validation apparaît dans la conversation de l'agent, au nom du spécialiste,
  avec la mention « demandé par le chef d'équipe pour : <task> ».
- Une validation « pour cette conversation » vaut pour la conversation de l'agent, chaîne comprise.
- Un spécialiste n'a jamais plus de droits que lui-même n'en a, même sollicité par un chef d'équipe.
  Le chef d'équipe ne transmet pas les siens.

### 6. Registre

- Chaque saut a son entrée : qui a sollicité qui, pour quelle conversation de quel agent, l'enveloppe,
  l'issue. Le registre d'audit filtre par chaîne : on voit en une vue tout ce qu'une demande de
  l'agent a déclenché.

### 7. Coûts

- Le coût en jetons d'une chaîne est rattaché à la conversation de l'agent, total et par collègue.
- Un plafond de jetons par chaîne, `BOT_HANDOFF_MAX_TOKENS`, défaut 0 = pas de plafond.

## Hors périmètre v1

- Des spécialistes qui discutent entre eux sans chef d'équipe (hors conversations de groupe, qui
  existent déjà).
- Un chef d'équipe qui crée lui-même de nouveaux collègues.
- Des collègues sur des instances différentes.

## Questions ouvertes

1. Le chef d'équipe a-t-il le droit de lire les documents que lui rendent les spécialistes, ou
   seulement leur réponse ? Proposition : seulement la réponse ; le spécialiste cite ses sources.
2. Un même modèle pour toute l'équipe, ou un modèle par collègue ? Proposition : par collègue (déjà
   possible), avec un modèle plus fort pour le chef d'équipe, ce qui recoupe la question Albert de la
   spec 06.

## Terminé quand

- Un chef d'équipe consulte trois spécialistes en parallèle, reçoit leurs réponses et rend une
  synthèse, dans un test d'intégration avec un modèle simulé, y compris après un redémarrage du
  serveur pendant l'attente.
- Une écriture demandée par un spécialiste s'arrête sur une carte de validation dans la conversation
  de l'agent, et le refus revient au chef d'équipe comme une phrase.
- Un spécialiste sans droit `bot` ne peut solliciter personne.
- Le registre montre la chaîne complète d'une demande.
- Page du guide `docs/guide/agents.md` (ce que voit l'agent) et `docs/guide/administrateurs.md`
  (créer une équipe) à jour.

## Découpage en issues

1. Rôle de chef d'équipe et équipe (droits `bot` accordés depuis la page du collègue).
2. Outil « consulter » : réponse rendue au chef d'équipe, parallèle, délai, reprise durable.
3. Affichage de la chaîne dans la conversation.
4. Validations d'un spécialiste dans la conversation de l'agent.
5. Registre filtré par chaîne et coût par chaîne.
