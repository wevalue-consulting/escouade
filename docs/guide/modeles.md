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
  Mistral ne donne pas de nom d'affichage : sans ce nom, on choisissait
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

Identifiant : `zai-glm-5-4`. Ligne d'usage : « Essayé sur un premier compte rendu de réunion : environ un brouillon sur quatre était à corriger, souvent sur qui peut le recevoir. Essayé aussi sur un classeur et des images joints, et pour ajouter un rendez-vous à l'agenda après validation. Peut mettre plusieurs minutes à répondre. »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 14 décembre 2026, `021f404a`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7707300370) | Répond en français sur des réunions fictives, toutes les citations retrouvées. |
| Utiliser les applications (appels d'outils) | Vérifiée | 14 décembre 2026, v0.2.28, [preuve](https://github.com/wevalue-consulting/escouade/issues/1270#issuecomment-7702022339) | Crée un rendez-vous après une validation, une seule fois, vérifié dans Outlook. |
| Raisonner avant de répondre | Essayée, avec une limite | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Raisonne avant de répondre. Avec une consigne détaillée, il peut raisonner jusqu'au plafond du banc, 12 000 jetons, sans écrire de texte. |
| Niveau de réflexion réglable | Non disponible |  | Le sélecteur n'en propose pas. La liste de Mistral donne « Faible », « Élevé » et « Maximal ». Le 22 décembre 2026, sur cinq questions courantes posées trois fois, « Faible » a répondu en 9 secondes au lieu de 51, en durée médiane, avec 9 réponses justes sur 15 contre 10. Mais deux courriels sur trois étaient à corriger, contre aucun au réglage par défaut : il n'est pas retenu. Les deux autres niveaux n'ont pas été essayés. |
| Lire une pièce jointe | Essayée, avec une limite | 14 décembre 2026, `9cfbfb4`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1316#issuecomment-7704673578) | Lit un classeur joint dès sa première action, avec l'outil prévu pour cela : deux réponses justes sur deux. Un seul classeur essayé, et aucun autre outil n'était offert. |
| Lire une image | Vérifiée | 22 décembre 2026, `a2d4998e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1831#issuecomment-7934968839) | 15 réponses justes sur 15 : cinq images inventées, trois essais chacune. Lit une capture d'écran, un tableau de chiffres, un schéma et des notes manuscrites imitées, et dit qu'un numéro flou ne se lit pas. De 6 à 61 secondes. |
| Premier compte rendu d'une réunion | Essayée, avec une limite | 21 et 22 décembre 2026, `2c2a72a8`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1825#issuecomment-7934032606) | 13 brouillons justes sur 18 avec la demande actuelle du bouton, de 17 à 177 secondes. Les cinq autres demandent si une personne que la réunion n'a pas prévue doit recevoir le compte rendu ou un extrait : vérifier les destinataires avant de diffuser. Toutes mesures réunies depuis le 14 décembre 2026 : 41 sur 53. |
| Choisir le collègue IA qui répond | Non testée |  | Jamais essayé pour choisir le collègue IA qui répond. |

### Mistral Small 4

Identifiant : `mistral-small-2603`. Ligne d'usage : « Essayé sur une liste de 20 documents à compléter, collée dans le message sans fichier. Ses comptes rendus et ses préparations de réunion sont à reprendre, et il s'est trompé en lisant un tableau en image. Sur des questions courantes, aucune réponse entièrement juste sur 15, et 5 sur 15 avec la réflexion « Élevé ». »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Répond en français, en quelques secondes sur un compte rendu. |
| Utiliser les applications (appels d'outils) | Essayée, avec une limite | 12 décembre 2026, `b78c03b8`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074) | Le 4 décembre, banc en cinq étapes juste 15 fois sur 15, sur une version que le relevé ne nomme pas (inventaire de #1063). Le 12 décembre, sur une demande pour la semaine, sans niveau de réflexion, il lit des outils sans utilité et ne répond juste aucune fois sur trois. |
| Raisonner avant de répondre | Essayée, avec une limite | 12 décembre 2026, `b78c03b8`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074) | Au réglage par défaut, il ne raisonne pas. Il raisonne quand on choisit le niveau de réflexion « Élevé ». |
| Niveau de réflexion réglable | Essayée, avec une limite | 22 décembre 2026, `528bd0ac`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1837#issuecomment-7937338068) | Le sélecteur propose « Élevé ». Sur cinq questions courantes posées trois fois : 5 réponses entièrement justes sur 15, contre aucune au réglage par défaut, en 5 secondes au lieu de 2, en durée médiane. Dix sur quinze restent à corriger. « Aucun », l'autre niveau de la liste de Mistral, revient au réglage par défaut. |
| Lire une pièce jointe | Essayée, avec une limite | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Lit la transcription jointe, mais décale des repères horaires. |
| Lire une image | Essayée, sans succès | 22 décembre 2026, `a2d4998e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1831#issuecomment-7934968839) | 6 réponses justes sur 15, sur les mêmes images que GLM-5.4. Lit le texte d'une capture d'écran, et dit qu'un numéro flou ne se lit pas. Mais, à chaque essai, il se trompe de ligne dans un tableau de chiffres, recopie un passage barré comme s'il était bon, et ajoute au schéma des explications qui n'y sont pas. |
| Premier compte rendu d'une réunion | Essayée, sans succès | 14 décembre 2026, `3457df0e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1292#issuecomment-7705865907) | Aucun brouillon juste sur six réunions fictives, avec l'une ou l'autre demande. |
| Choisir le collègue IA qui répond | Vérifiée | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Six bons choix sur six, de 0,7 à 1,3 seconde. Pas remesuré depuis. |

### Mistral Large 4

Identifiant : `mistral-large-4-0`. Ligne d'usage : « Essayé sur un premier compte rendu de réunion : un brouillon sur deux était à corriger, souvent pour un détail que la réunion ne dit pas. Essayé aussi pour lire et créer dans Docs et Fichiers, et sur des images jointes : environ une réponse sur quatre était à corriger. »

| Capacité | État | Essai | Ce qui a été vu |
|---|---|---|---|
| Répondre en français | Vérifiée | 4 décembre 2026, v0.2.1, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Répond en français, servi par Mistral en direct. |
| Utiliser les applications (appels d'outils) | Vérifiée | 4 décembre 2026, v0.2.1 et v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Banc en cinq étapes juste 15 fois sur 15. Une carte de validation refusée : rien n'est écrit. |
| Raisonner avant de répondre | Vérifiée | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Raisonne à chaque question. L'affichage de son raisonnement n'a pas été revérifié depuis. |
| Niveau de réflexion réglable | Non disponible |  | Le sélecteur n'en propose pas. La liste de Mistral donne « Faible », « Moyen » et « Élevé », ce dernier étant son réglage par défaut selon sa documentation. Le 22 décembre 2026, sur cinq questions courantes posées deux fois, « Faible » a répondu en 6 secondes au lieu de 12, en durée médiane, mais avec 5 réponses justes sur 10 contre 8 : il n'est pas retenu. « Moyen » n'a pas été essayé. |
| Lire une pièce jointe | Essayée, avec une limite | 21 décembre 2026, `5aedcea6`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769) | Lit la transcription jointe : 184 citations sur 185 retrouvées mot pour mot, aucun repère décalé. Aucun autre type de pièce essayé. |
| Lire une image | Essayée, avec une limite | 22 décembre 2026, `a2d4998e`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1831#issuecomment-7934968839) | 11 réponses justes sur 15, sur les mêmes images que GLM-5.4. Tous les chiffres sont justes. Les quatre autres réponses ont une lettre fausse dans un nom, ou un lien que le schéma ne montre pas. De 2 à 8 secondes. |
| Premier compte rendu d'une réunion | Essayée, avec une limite | 21 décembre 2026, `5aedcea6`, [preuve](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769) | 9 brouillons justes sur 18 avec la demande du bouton, de 10 à 63 secondes. Huit sur 18 disent quelque chose que la réunion ne dit pas : relire avant de diffuser. Pas conseillé pour une démonstration. |
| Choisir le collègue IA qui répond | Essayée, avec une limite | 4 décembre 2026, v0.2.2, [preuve](https://github.com/wevalue-consulting/escouade/issues/1063#issuecomment-7711531547) | Cinq bons choix, mais un délai de 10 secondes dépassé sur six : écarté pour cet usage. |

Le 21 décembre 2026, Mistral Large 4 et GLM-5.4 ont reçu la même demande de compte rendu, sur les mêmes
réunions ([#1816](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769)).
Avec douze autres essais le lendemain
([#1825](https://github.com/wevalue-consulting/escouade/issues/1825#issuecomment-7934032606)), GLM-5.4 en est à
13 brouillons justes sur 18, contre 9 sur 18. Un tel écart peut encore tenir au hasard : ces essais ne disent
pas lequel des deux est le plus juste.
Avant le 21 décembre, ils n'avaient en commun que le banc du 4 décembre. Le 22, les trois modèles ont lu les
mêmes images ([#1831](https://github.com/wevalue-consulting/escouade/issues/1831#issuecomment-7934968839)). Les
autres comparaisons sur le même exemple opposent GLM-5.4 à Mistral Small 4 : le premier compte rendu (#1292) et
la transcription Littoral avant et après #1305 (#1303).

Les essais de #1292 et #1303 portaient sur l'ancienne version de Littoral, où l'échéance de `02:12` était
écrite « le 16 décembre 2026 avant midi ». Depuis #1669, elle est relative (« demain avant midi ») : un
essai d'après, comme #1816 et #1825, ne s'y compare pas directement sur cette réunion.

**GLM-5.4 varie d'un essai à l'autre.** La même demande de compte rendu a donné 3 brouillons justes sur 6
le 21 décembre 2026 et 10 sur 12 le 22. Ce soir-là, celle du 14 décembre en a donné 10 sur 12 elle aussi : la
comparaison ne détecte pas de baisse entre les deux demandes, sans prouver qu'elles se valent. Elle ne dit rien
des notes qu'Escouade ajoute quand il manque des passages (#1488, #1502) ou quand la pièce est un export
Markdown (#1490) : ces réunions ne les déclenchent pas. Un chiffre tiré d'une demi-douzaine d'essais ne suffit
donc pas à juger ce modèle.

## Choisir pour sa tâche

Ce que les essais permettent de dire, tâche par tâche. Le nom technique n'est pas nécessaire : la
ligne d'usage du sélecteur dit la même chose.

- **Préparer le premier compte rendu d'une réunion.** Relisez toujours avant de diffuser : aucun modèle
  essayé n'est juste à chaque fois.
  - GLM-5.4 : 13 brouillons justes sur 18 avec la demande actuelle, les 21 et 22 décembre 2026, et 41 sur 53
    toutes mesures réunies ([#1825](https://github.com/wevalue-consulting/escouade/issues/1825#issuecomment-7934032606)).
    Vérifiez d'abord les destinataires, dans « Points à confirmer » : c'est là que les cinq brouillons à
    corriger demandent si une personne de plus doit recevoir le compte rendu ou un extrait, alors que la
    réunion a dit à qui il va. La partie « Diffusion » nommait les bonnes personnes. Vérifiez aussi les
    actions : trois brouillons sur 53 y rangent la validation d'un extrait, alors que personne ne s'y est engagé.
  - Mistral Large 4 : 9 brouillons justes sur 18 le 21 décembre 2026
    ([#1816](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769)).
    Vérifiez le titre, les participants, les actions avec leur destinataire, et la diffusion : huit
    fois sur dix-huit, il ajoute un détail que la réunion ne dit pas, jusqu'à un participant de trop.
    Les décisions étaient justes 18 fois sur 18.
  - Mistral Small 4 : aucun brouillon juste sur six réunions.

  **Comptez d'une à plusieurs minutes avec GLM-5.4.** Le modèle raisonne d'abord, et l'écran ne montre que
  « Réflexion… » pendant ce temps. Par un banc, avec la demande actuelle, les brouillons ont pris
  de 17 secondes à trois minutes ([#1825](https://github.com/wevalue-consulting/escouade/issues/1825#issuecomment-7934032606)).
  Dans l'application, sur l'instance pilote, un essai du 14 décembre 2026 (v0.2.30) a mis
  3 min 46 s avant le premier mot et 3 min 59 s jusqu'à la fin de la réponse
  ([#1303](https://github.com/wevalue-consulting/escouade/issues/1303#issuecomment-7715631624)).
  C'est un seul essai : la durée varie d'une fois à l'autre. Par le banc, sur 18 essais chacun, la moitié
  des brouillons étaient finis en 20 secondes avec Mistral Large 4, en 72 secondes avec GLM-5.4.
- **Créer un rendez-vous dans l'agenda, lire un classeur joint.** Essayés avec GLM-5.4 seulement,
  sur un ou deux cas, avec la validation attendue.
- **Préparer une rencontre**, par exemple les décisions acquises et les points à arbitrer avant une
  réunion. Essayé avec Mistral Small 4 seulement, sur des notes données dans le message : aucune
  réponse juste sur trois au réglage par défaut, une sur trois avec le niveau de réflexion « Élevé »,
  que le sélecteur propose depuis #1837
  ([#1045](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074)).
  GLM-5.4 et Mistral Large 4 n'y ont pas été essayés.
- **Lire une image jointe** : une capture d'écran, un tableau, un schéma, des notes. Les trois modèles ont reçu
  l'image à chaque essai, et aucun n'a inventé un numéro illisible
  ([#1831](https://github.com/wevalue-consulting/escouade/issues/1831#issuecomment-7934968839)).
  - GLM-5.4 : 15 réponses justes sur 15. C'est le plus sûr des trois sur ces images, et le plus lent.
  - Mistral Large 4 : 11 sur 15. Les chiffres sont justes ; relisez les noms propres, et les liens qu'il décrit
    entre les étapes d'un schéma.
  - Mistral Small 4 : 6 sur 15. Ne lui confiez pas un tableau de chiffres en image : il a donné le chiffre d'une
    autre ligne trois fois sur trois. Il recopie aussi un passage
    barré comme s'il était bon, et ajoute à un schéma des explications qui n'y sont pas.

  Les images d'essai étaient nettes et fabriquées pour cela : une vraie photo de tableau blanc, une vraie écriture
  ou un grand tableau n'ont pas été essayés. Certains modèles ne prennent pas les images : voir
  [Joindre une image](agents.md#joindre-une-image) pour ce que la personne lit alors.
- **Compléter une liste de documents collée dans le message.** Essayé avec Mistral Small 4
  seulement : une liste de 20 pièces juste 9 fois sur 9, sans fichier joint ni appel d'outil.
  Compléter une liste jointe en fichier n'a été essayé avec aucun modèle.
- **Une question courante** : répondre au courriel d'un usager, lire un budget, faire un planning, tirer les
  actions de notes, appliquer un règlement, le tout écrit dans le message. Au réglage par défaut, GLM-5.4 a donné
  10 réponses justes sur 15, Mistral Large 4 en a donné 8 sur 10 : ces essais ne les départagent pas. Mistral
  Small 4 n'en a donné aucune sur 15, et 5 sur 15 avec la réflexion « Élevé »
  ([#1837](https://github.com/wevalue-consulting/escouade/issues/1837#issuecomment-7937338068)).

Ce qui n'est écrit nulle part ici n'a pas été essayé : un compte rendu long, une réunion en
anglais.

## Le niveau de réflexion

Cette section parle des trois modèles de Mistral ci-dessus. **Disponible** pour Mistral Small 4 seulement. Un modèle qui réfléchit davantage raisonne plus longtemps avant
d'écrire. Dans la liste des modèles, sous « Réflexion », choisissez « Élevé » ou « Par défaut ».

**Si vous ne choisissez rien, rien ne change.** « Par défaut » n'envoie aucun niveau : le modèle garde son propre
réglage, y compris dans une routine. Seul un appel dont personne ne lit la réponse, le choix des compétences
utiles au message, demande de lui-même le niveau le plus bas à GLM-5.4 et à Mistral Large 4 (#1801). Un niveau choisi vaut pour le sujet. Si vous passez à un modèle qui ne le
propose pas, il est retiré.

Avec un autre fournisseur qui annonce ses niveaux dans sa liste, comme Anthropic ou xAI, le sélecteur les propose.
Une routine sans choix y demande « Élevé », quand le modèle le propose et ne réfléchit pas déjà autant.

La liste de Mistral, relue le 22 décembre 2026, donne des niveaux aux trois modèles. Escouade ne propose que ceux
qui, essayés dans l'application, changent quelque chose d'utile : la durée sans perte de justesse, ou la justesse
([#1837](https://github.com/wevalue-consulting/escouade/issues/1837#issuecomment-7937338068)).

| Modèle | Niveau essayé | Durée médiane | Réponses justes | Dans le sélecteur |
|---|---|---|---|---|
| GLM-5.4 | Par défaut | 51 secondes (de 8 à 222) | 10 sur 15 | Réglage sans choix |
| GLM-5.4 | Faible | 9 secondes (de 2 à 64) | 9 sur 15 | Non : deux courriels sur trois à corriger, contre aucun |
| Mistral Large 4 | Par défaut | 12 secondes (de 7 à 236) | 8 sur 10 | Réglage sans choix |
| Mistral Large 4 | Faible | 6 secondes (de 5 à 167) | 5 sur 10 | Non : trois réponses justes de moins |
| Mistral Small 4 | Par défaut | 2 secondes (de 1 à 6) | 0 sur 15 | Réglage sans choix |
| Mistral Small 4 | Élevé | 5 secondes (de 4 à 9) | 5 sur 15 | Oui : cinq réponses justes de plus |

Ce qu'il faut savoir :

- **« Élevé » ne rend pas Mistral Small 4 fiable** : dix réponses sur quinze restaient à corriger. Dans ces essais,
  GLM-5.4 et Mistral Large 4 ont donné plus de réponses justes que lui.
- **Les essais sont peu nombreux, et deux décisions sont fragiles.** Le refus de « Faible » sur GLM-5.4 tient à une
  seule note. Pour Mistral Small 4, si on acceptait un pourcentage mal arrondi (91,99 % pour 92 %), l'écart
  tomberait à trois ou quatre réponses justes selon la lecture d'une réponse, pour un seuil de quatre. Une mesure plus
  ancienne, sur d'autres demandes, allait dans le même sens que celle-ci
  ([#1045](https://github.com/wevalue-consulting/escouade/issues/1045#issuecomment-7644725074)).
- **« Élevé » n'a été essayé ni avec une application ni avec une pièce jointe.** Le premier compte rendu d'une
  réunion n'a été essayé avec aucun de ces niveaux.
- **Le niveau ne suit pas un collègue IA consulté.** Quand le collègue IA à qui vous écrivez en consulte un autre
  (« A demandé à … »), celui-ci tourne sur le modèle par défaut, à son réglage. Les durées du tableau comptent
  quatre essais de ce genre, de 64 à 236 secondes. Sans eux, Mistral Large 4 passe de 9 à 5 secondes.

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
