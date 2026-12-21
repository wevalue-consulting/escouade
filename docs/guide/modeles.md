<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Modèles : ce qui est vérifié

Cette page s'adresse aux agents publics qui choisissent un modèle pour un sujet, et aux
administrateurs qui autorisent les modèles. Elle dit, pour chaque modèle que l'équipe a essayé dans
Escouade, ce qui a été vu, quand, sur quelle version, et avec quelle limite (#1063). Elle ne classe pas les modèles : la
grille par rôle et par coût viendra de l'évaluation (#95).

## En bref

**Disponible.** Le sélecteur de modèle de la zone de saisie, et le dialogue « Modèles autorisés »
d'Administration > Fournisseurs, montrent pour chaque modèle :

- son **nom propre**, tel que le fournisseur l'écrit (« GLM-5.4 », « Mistral Small 4 »). La liste de
  Mistral, telle qu'Escouade la lit, ne donne que des identifiants : sans ce nom, on choisissait
  entre `zai-glm-5-4` et `mistral-small-2603` ;
- une **ligne d'usage**, tirée des essais : ce sur quoi le modèle a été essayé, et sa limite la plus
  utile. Elle ne promet ni vitesse ni qualité qu'aucun essai n'a mesurée ;
- son **identifiant exact**, quand le nom propre en diffère : après la ligne d'usage dans le
  sélecteur, juste sous le nom dans « Modèles autorisés », que la liste se règle dans l'écran ou soit
  fixée par la configuration (#1422). Dans « Modèles autorisés », il porte le préfixe du point
  d'accès (`openai/zai-glm-5-4`) : `openai/` dit que le fournisseur répond comme l'API d'OpenAI, pas
  que le modèle vient d'OpenAI. La section « Utilisation » d'Administration > Fournisseurs compte, exécution
  par exécution, le modèle d'un collègue IA intégré sous le nom tel que la liste l'écrit, avec ce
  préfixe, et celui d'un collègue IA distant sous le nom que sa réponse donne. Elle montre ce nom
  sous le nom propre.

Un modèle que personne n'a essayé dit « Capacités non vérifiées dans Escouade ». Il n'est ni bon ni
mauvais : il n'a pas été essayé ici. Rien de cette page ne change le modèle par défaut ni
l'aiguillage des messages de l'accueil, qui restent à la configuration.

## Les états d'une capacité

| État | Ce qu'il veut dire |
|---|---|
| Vérifiée | Essayée sur Escouade, sur une version nommée, et elle tient. L'essai passe par l'application, ou par un banc qui envoie au modèle les demandes du produit. La preuve est un commentaire public du dépôt. |
| Essayée, avec une limite | Essayée, elle tient en partie : la limite est écrite à côté. |
| Essayée, sans succès | Essayée, elle ne tient pas. |
| Non testée | Personne ne l'a essayée dans Escouade, même si le fournisseur l'annonce. |
| Non disponible | Escouade ou le fournisseur ne l'offre pas pour ce modèle. |
| Désactivée sur l'instance | L'administrateur ne l'a pas ouverte : un modèle qu'il n'autorise pas, une dictée sans clé, la conversation vocale coupée. C'est un réglage du déploiement : Administration le montre, cette page ne le dit pas. |

Les essais ne valent que pour l'identifiant essayé. Un alias qui change de modèle avec le temps
(`mistral-small-latest`, `mistral-large`) reste « non vérifié ».

Deux mots reviennent dans les tableaux. Un **banc** est un programme d'essai de l'équipe : il rejoue
les demandes d'Escouade sur des données fictives, et compte les réponses justes. Un **jeton** est un
morceau de mot : c'est l'unité que le modèle compte, en lecture comme en écriture.

## Les modèles essayés

Les essais retenus ici sont ceux où le modèle était servi par Mistral en région UE. L'inventaire
complet, avec les essais qui ne prouvent rien d'un modèle mis à part, est sur
[#1063](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547). Pour
les essais du 4 décembre, cet inventaire est le résumé public d'un relevé de l'instance de test qui
n'est pas publié.

### GLM-5.4

Identifiant : `zai-glm-5-4`. Ligne d'usage : « Essayé sur un premier compte rendu de réunion, sur un classeur joint, et pour ajouter un rendez-vous à l'agenda après validation. Peut mettre plusieurs minutes à répondre. »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 14 décembre 2026, `021f404a`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7707300370) | Répond en français sur des réunions fictives, toutes les citations retrouvées. |
| Utiliser les applications (appels d'outils) | Vérifiée | 14 décembre 2026, v0.2.28, [preuve](https://github.com/wevalue-consulting/escouade/issues/1270#issuecomment-7702022339) | Crée un rendez-vous après une validation, une seule fois, vérifié dans Outlook. |
| Raisonner avant de répondre | Essayée, avec une limite | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Raisonne avant de répondre. Avec une consigne détaillée, il peut raisonner jusqu'au plafond du banc, 12 000 jetons, sans écrire de texte. |
| Niveau de réflexion réglable | Non disponible |  | La liste de Mistral ne donne pas de niveaux pour ce modèle : le sélecteur n'en propose pas, et le modèle tourne à son réglage par défaut. |
| Lire une pièce jointe | Essayée, avec une limite | 14 décembre 2026, `9cfbfb4`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1316#issuecomment-7704673578) | Lit un classeur joint dès sa première action, avec l'outil prévu pour cela : deux réponses justes sur deux. Un seul classeur essayé, et aucun autre outil n'était offert. |
| Lire une image | Non testée |  | Mistral annonce l'entrée image ; personne ne l'a essayée ici. |
| Premier compte rendu d'une réunion | Essayée, avec une limite | 14 décembre 2026, `021f404a`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7707300370) | 15 brouillons justes sur 19 avec la demande du bouton, de 20 à 147 secondes. Deux fausses actions sur 19 : relire avant de diffuser. Le 21 décembre 2026, 3 sur 6, de 52 à 108 secondes (#1816). |
| Choisir le collègue IA qui répond | Non testée |  | Jamais essayé pour choisir le collègue IA qui répond. |

### Mistral Small 4

Identifiant : `mistral-small-2603`. Ligne d'usage : « Essayé sur une liste de 20 documents à compléter, collée dans le message sans fichier. Ses comptes rendus et ses préparations de réunion sont à reprendre. »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Répond en français, en quelques secondes sur un compte rendu. |
| Utiliser les applications (appels d'outils) | Essayée, avec une limite | 12 décembre 2026, `b78c03b8`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074) | Le 4 décembre, banc en cinq étapes juste 15 fois sur 15, sur une version que le relevé ne nomme pas (inventaire de #1063). Le 12 décembre, sur une demande pour la semaine, sans niveau de réflexion, il lit des outils sans utilité et ne répond juste aucune fois sur trois. |
| Raisonner avant de répondre | Essayée, avec une limite | 12 décembre 2026, `b78c03b8`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074) | Sans niveau de réflexion, il ne raisonne pas, et le sélecteur n'en propose pas pour ce modèle. |
| Niveau de réflexion réglable | Non disponible |  | La liste de Mistral ne donne pas de niveaux pour ce modèle : le sélecteur n'en propose pas, et le modèle tourne à son réglage par défaut. |
| Lire une pièce jointe | Essayée, avec une limite | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Lit la transcription jointe, mais décale des repères horaires. |
| Lire une image | Non testée |  | Mistral annonce l'entrée image ; personne ne l'a essayée ici. |
| Premier compte rendu d'une réunion | Essayée, sans succès | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Aucun brouillon juste sur six réunions fictives, avec l'une ou l'autre demande. |
| Choisir le collègue IA qui répond | Vérifiée | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Six bons choix sur six, de 0,7 à 1,3 seconde. Pas remesuré depuis. |

### Mistral Large 4

Identifiant : `mistral-large-4-0`. Ligne d'usage : « Essayé sur un premier compte rendu de réunion : un brouillon sur deux était à corriger, souvent pour un détail que la réunion ne dit pas. Essayé aussi pour lire et créer dans Docs et Fichiers. »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 4 décembre 2026, v0.2.1, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Répond en français, servi par Mistral en direct. |
| Utiliser les applications (appels d'outils) | Vérifiée | 4 décembre 2026, v0.2.1 et v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Banc en cinq étapes juste 15 fois sur 15. Une carte de validation refusée : rien n'est écrit. |
| Raisonner avant de répondre | Vérifiée | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Raisonne à chaque question. L'affichage de son raisonnement n'a pas été revérifié depuis. |
| Niveau de réflexion réglable | Non disponible |  | La liste de Mistral ne donne pas de niveaux pour ce modèle : le sélecteur n'en propose pas, et le modèle tourne à son réglage par défaut. |
| Lire une pièce jointe | Essayée, avec une limite | 21 décembre 2026, `5aedcea6`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769) | Lit la transcription jointe : 184 citations sur 185 retrouvées mot pour mot, aucun repère décalé. Aucun autre type de pièce essayé. |
| Lire une image | Non testée |  | La fiche de Mistral se contredit sur l'entrée image ; personne ne l'a essayée. |
| Premier compte rendu d'une réunion | Essayée, avec une limite | 21 décembre 2026, `5aedcea6`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769) | 9 brouillons justes sur 18 avec la demande du bouton, de 10 à 63 secondes. Huit sur 18 disent quelque chose que la réunion ne dit pas : relire avant de diffuser. Pas conseillé pour une démonstration. |
| Choisir le collègue IA qui répond | Essayée, avec une limite | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Cinq bons choix, mais un délai de 10 secondes dépassé sur six : écarté pour cet usage. |

Le 21 décembre 2026, Mistral Large 4 et GLM-5.4 ont reçu la même demande de compte rendu, sur les mêmes
réunions ([#1816](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769)).
Six tirages de GLM-5.4 contre dix-huit ne permettent pas de dire lequel des deux est le plus juste.
Avant ce jour, ils n'avaient en commun que le banc du 4 décembre. Les autres comparaisons sur le même
exemple opposent GLM-5.4 à Mistral Small 4 : le premier compte rendu (#1292) et la transcription Littoral
avant et après #1305 (#1303).

Les essais de #1292 et #1303 portaient sur l'ancienne version de Littoral, où l'échéance de `02:12` était
écrite « le 16 décembre 2026 avant midi ». Depuis #1669, elle est relative (« demain avant midi ») : un
essai d'après, comme #1816, ne s'y compare pas directement sur cette réunion.

## Choisir pour sa tâche

Ce que les essais permettent de dire, tâche par tâche. Le nom technique n'est pas nécessaire : la
ligne d'usage du sélecteur dit la même chose.

- **Préparer le premier compte rendu d'une réunion.** Relisez toujours avant de diffuser : aucun modèle
  essayé n'est juste à chaque fois.
  - GLM-5.4 : 15 brouillons justes sur 19 le 14 décembre 2026, 3 sur 6 le 21. Vérifiez les actions
    (le 14, deux brouillons sur 19 y rangeaient la validation d'un extrait) et les destinataires (le 21,
    trois sur 6 remettaient « à confirmer » une personne que la réunion exclut).
  - Mistral Large 4 : 9 brouillons justes sur 18 le 21 décembre 2026
    ([#1816](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769)).
    Vérifiez le titre, les participants, les actions avec leur destinataire, et la diffusion : huit
    fois sur dix-huit, il ajoute un détail que la réunion ne dit pas, jusqu'à un participant de trop.
    Les décisions étaient justes 18 fois sur 18.
  - Mistral Small 4 : aucun brouillon juste sur six réunions.

  **Comptez d'une à plusieurs minutes avec GLM-5.4.** Le modèle raisonne d'abord, et l'écran ne montre que
  « Réflexion… » pendant ce temps. Par un banc, les brouillons ont pris de 20 secondes à deux minutes et
  demie ([#1292](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7707300370)).
  Dans l'application, sur l'instance pilote, un essai du 14 décembre 2026 (v0.2.30) a mis
  3 min 46 s avant le premier mot et 3 min 59 s jusqu'à la fin de la réponse
  ([#1303](https://github.com/wevalue-consulting/escouade/issues/1303#issuecomment-7715631624)).
  C'est un seul essai : la durée varie d'une fois à l'autre. Par le banc du 21 décembre, la moitié des
  brouillons étaient finis en 20 secondes avec Mistral Large 4, en 63 secondes avec GLM-5.4.
- **Créer un rendez-vous dans l'agenda, lire un classeur joint.** Essayés avec GLM-5.4 seulement,
  sur un ou deux cas, avec la validation attendue.
- **Préparer une rencontre**, par exemple les décisions acquises et les points à arbitrer avant une
  réunion. Essayé avec Mistral Small 4 seulement, sur des notes données dans le message : aucune
  réponse juste sur trois au réglage d'Escouade, une sur trois avec un niveau de réflexion que le
  sélecteur ne propose pas
  ([#1045](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074)).
  GLM-5.4 et Mistral Large 4 n'y ont pas été essayés.
- **Compléter une liste de documents collée dans le message.** Essayé avec Mistral Small 4
  seulement : une liste de 20 pièces juste 9 fois sur 9, sans fichier joint ni appel d'outil.
  Compléter une liste jointe en fichier n'a été essayé avec aucun modèle.
- **Une réponse courte.** Les trois modèles répondent en français. Aucun essai ne compare leur
  justesse sur une même question courte.

Ce qui n'est écrit nulle part ici n'a pas été essayé : lire une image, un compte rendu long, une
réunion en anglais. Le sélecteur ne propose de niveau de réflexion pour aucun des trois
modèles : la liste de Mistral n'en donne pas. Le banc de #1045 en a posé un sur Small 4, en
dehors du sélecteur.

## Ajouter un modèle, ou un essai

Pour l'équipe produit. Le registre est `shared/modeles-verifies.ts`, et cette page en suit les
tableaux : un test vérifie qu'ils disent la même chose.

1. Essayez le modèle dans Escouade, sur des données fictives, par son identifiant exact. Un appel
   payant s'inscrit d'abord au registre des provisions de l'équipe.
2. Publiez le résultat en commentaire d'une issue du dépôt : date, version ou commit, nombre
   d'essais, résultat, limite.
3. Ajoutez l'entrée au registre avec le lien de ce commentaire, puis la ligne à cette page.

## Limites

- Les essais sont peu nombreux, souvent un seul tirage par cas, sur une seule instance de test.
- Pour Mistral Large 4, le banc des appels d'outils et le choix du collègue IA datent du 4 décembre 2026
  (v0.2.0 à v0.2.2). Il a servi depuis au rejeu de Docs et Fichiers, le 15 décembre
  ([#1419](https://github.com/wevalue-consulting/escouade/issues/1419#issuecomment-7730623073)), puis, le 21, à
  la répétition de la démonstration et au premier compte rendu.
- La grille par rôle, avec le coût mensuel estimé, reste à publier (#95).
