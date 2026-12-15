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

L'équipe produit trouve à part comment mesurer une version : [Évaluation](evaluation.md). Ce que
l'équipe a vérifié de chaque modèle est dans [Modèles : ce qui est vérifié](modeles.md). Pour
montrer Escouade en cinq minutes, sans préparation le jour même : [Démonstration](demonstration.md).

## Après une réunion, diffuser un compte rendu de Docs

Avant de demander un brouillon, confirmez qui peut recevoir le compte rendu, copies comprises.
Une présence à la réunion, un prénom ou une adresse interne ne suffisent pas. Vérifiez ensuite
dans Docs que chaque destinataire peut ouvrir le document. Votre propre accès ne le garantit pas.

En cas de doute, gardez le document privé et demandez d’attendre. Si une carte est déjà ouverte,
refusez la proposition. Pour transmettre un extrait, faites approuver séparément le texte exact
et la liste des destinataires avant de préparer un nouveau brouillon. N’ajoutez ni pièce jointe
ni droit d’accès par défaut. Répondre à une question ou valider un brouillon n’autorise aucun envoi.

La mention **Accès Docs non vérifié** apparaît sur les cartes de brouillon de Messagerie et
d’Outlook et sur la carte d’envoi de Messagerie quand Escouade reconnaît dans le message un lien
vers un document de votre instance Docs. Escouade n’ouvre pas le lien pour ce contrôle. Un lien
indirect peut passer inaperçu et une règle peut permettre de créer un brouillon sans carte.

Sous ce rappel, la carte dit ce que Docs indique pour chaque destinataire, lu avec votre compte
Docs à l’ouverture de la carte : **peut ouvrir le document dans Docs**, **aucun accès dans
Docs** ou **accès inconnu**. Un accès inconnu ne bloque rien : vérifiez-le dans Docs. Si un
destinataire n’a aucun accès, refusez pour garder le document privé, ou partagez-le dans Docs
avant de valider. Une invitation envoyée depuis Docs à une personne qui ne s’y est jamais
connectée ne devient un accès qu’à sa première connexion, et la carte peut mettre quelques
minutes à le voir. Escouade ne modifie jamais les accès du document. Pour un document partagé, la
vérification nominative demande que l’exploitant de Docs ouvre la liste des accès à Escouade
([Docs](administrateurs.md)) ; sans elle, Escouade ne sait conclure que pour un document public
ou que personne d’autre que vous ne peut ouvrir. Une réponse Outlook ne part qu’à l’expéditeur du
message d’origine : la carte ne la vérifie pas, et dit que les destinataires n’ont pas été
vérifiés. Au-delà de cinq documents ou de vingt destinataires, la carte dit que la vérification
est partielle.

Après l’enregistrement du brouillon, le rappel reste visible dans votre fil, même si les
détails sont repliés, tant que la demande figure parmi vos 100 dernières demandes de validation.
La liste des accès y est relue à chaque ouverture.

Avant d’envoyer le brouillon depuis votre boîte mail, relisez les adresses et vérifiez dans
Docs que chaque destinataire peut toujours ouvrir le lien, y compris les personnes en copie.
Les droits peuvent avoir changé depuis l’enregistrement. Faites ce contrôle même sans rappel.

Pour préparer la réunion suivante, [retrouvez le compte rendu dans Docs](agents.md#préparer-la-réunion-suivante-avec-le-compte-rendu-de-docs)
ou [travaillez sur les pièces autorisées](agents.md#préparer-une-bilatérale-sur-pièces).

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
