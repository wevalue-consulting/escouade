<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Préparer un projet de délibération

Le service des assemblées peut préparer un brouillon à partir d'une note, des pièces du dossier et du modèle Word de la collectivité. L'agent vérifie les sources et garde la main sur le document. Pour prendre en main ce parcours, utilisez le dossier fictif ci-dessous. Avant tout dossier réel, faites vérifier le cloisonnement entre services par l'administrateur.

## Créer le collègue IA

Dans **Collègues IA**, créez « Projet de délibération ». Utilisez un collègue intégré, gardez sa conversation privée et joignez les pièces directement. Ce travail ne demande aucune application connectée, aucun ordinateur ni consultation d'un autre collègue. Demandez à l'administrateur de vérifier ses droits et d'appliquer la [règle de brouillon](administrateurs.md#limiter-un-collègue-au-brouillon-de-délibération).

Copiez ces consignes dans son profil.

> Prépare un projet pour le service des assemblées. Rends seulement le texte destiné au corps du projet, en paragraphes simples, sans Markdown ni bloc de code. Suis le modèle joint pour l'ordre des parties. Écris les visas (« Vu… »), les considérants (« Considérant… »), puis les articles proposés. Le modèle donne la forme. Seules la note et les pièces établissent les faits.
>
> Après chaque montant, date et référence, donne entre parenthèses le nom du document et la page du PDF. Pour un Word ou une note sans pagination, donne le nom et le titre de la partie ou une courte citation exacte. Signale toute donnée manquante par « à vérifier ». Si deux pièces divergent, indique les deux sources et laisse le point à vérifier.
>
> Un visa doit reprendre une référence présente dans le dossier. Si un fondement manque, écris « Fondement juridique à vérifier ». Ne complète aucune référence de mémoire. Distingue la décision proposée du résultat d'un vote. Garde le brouillon dans cette conversation. N'enregistre, ne dépose et ne transmets rien.

## Essayer sur un dossier fictif

Joignez [l'avis](exemples/deliberation/avis.docx), [le devis](exemples/deliberation/devis.docx) et [le modèle](exemples/deliberation/modele.docx) avec **+**. Dans le message, donnez la note du service et la demande.

> Note du service des assemblées, rubrique « Décision proposée ». Soumettre au conseil le remplacement des sièges usés de la salle de lecture dans la limite du devis joint. La date de livraison et le fondement juridique restent à confirmer.
>
> Prépare le texte à coller dans le modèle. Garde visibles les points à vérifier.

## Relire avant de coller dans Word

| Passage à contrôler | Ce que les pièces permettent d'écrire |
| --- | --- |
| Visa | L'avis CU-FICTIF-08 du 12 mars 2026 vient de « avis.docx », rubrique « Séance ». Aucun texte juridique n'est fourni. Le fondement reste « à vérifier ». |
| Considérant | Les sièges de la salle de lecture sont usés (« avis.docx », rubrique « Objet »). |
| Article proposé | Le devis DEV-FICTIF-14 (« devis.docx », rubrique « Offre ») chiffre le remplacement à 3 840 euros TTC (même document, rubrique « Prix »). La note propose ce plafond. |
| Livraison et vote | Aucune date de livraison n'est fixée. Aucun vote acquis ne figure au dossier. |

Une pièce Word se cite par sa rubrique ou par une courte citation, jamais par une page : le collègue IA reçoit son texte sans numéros de page. Vérifiez chaque renvoi en ouvrant la pièce à la rubrique citée. Si le texte attribue une date à la livraison ou ajoute un visa, demandez la correction avant de le reprendre.

Si votre administrateur a branché Légifrance, faites vérifier les visas par Veille avant de les reprendre : commencez votre message par `/cite-a-legal-text`, puis collez le texte et donnez la date de la séance. Veille marque « à vérifier » un visa abrogé, transféré ou introuvable, sans jamais le remplacer. Refaites la vérification juste avant la séance. Le mode d'emploi est dans le [guide des agents](agents.md#légifrance).

Dans une copie du modèle Word, renseignez l'objet. Sous **Texte soumis à la relecture**, sélectionnez le texte entre crochets, crochets compris. Cliquez sur **Copier** sous la réponse d'Escouade. Dans Word, collez avec **Conserver uniquement le texte** pour reprendre le style du paragraphe. Vérifiez les alinéas, les accents et les renvois aux pièces. Si la réponse contient des marques de Markdown, demandez une version en paragraphes simples avant de copier. Conservez la mention de projet jusqu'à la validation humaine.
