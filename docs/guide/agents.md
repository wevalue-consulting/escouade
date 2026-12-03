# Guide de l'agent

## Se connecter

**Disponible.** Ouvrez l'adresse d'Escouade donnée par votre DSI et cliquez sur **ProConnect**. Vous
vous connectez avec votre identité professionnelle habituelle, sans nouveau compte ni nouveau mot de
passe.

## Confier une tâche

**Disponible.** Choisissez un collègue IA (un « Bot » à l'écran) et écrivez votre demande comme à un
collègue :

> Prépare une réponse au courrier de l'association, dans le ton de nos réponses habituelles.

Soyez précis sur le résultat attendu : le document à produire, le ton, la date limite, la personne
concernée. Le collègue IA vous montre ce qu'il fait au fur et à mesure.

## Voir ce qu'il fait

**Disponible.** Chaque collègue IA travaille sur son propre poste isolé, avec un navigateur, des
fichiers et des outils. À côté de la conversation :

- l'**écran** montre ce qu'il regarde ;
- la liste **Activity** (activité) montre ce qu'il a lancé, lu et enregistré dans cette conversation.

Un fichier enregistré apparaît avec son chemin et sa taille, jamais avec son contenu.

## Valider ou refuser une action

**Disponible.** Avant une action sensible, le collègue IA s'arrête et vous montre une carte. Sont
toujours concernés : supprimer, envoyer à d'autres personnes, partager, publier, payer, modifier un
mot de passe ou des paramètres de sécurité.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','actorBkg':'#000091','actorTextColor':'#ffffff','actorBorder':'#000091','actorLineColor':'#000091','signalColor':'#000091','signalTextColor':'#141428','noteBkgColor':'#f6f6f6','noteBorderColor':'#000091','labelBoxBkgColor':'#f5f5fe','labelBoxBorderColor':'#000091','labelTextColor':'#000091','loopTextColor':'#000091','altSectionBkgColor':'#f6f6f6'}}}%%
sequenceDiagram
  actor A as Agent
  participant E as Escouade
  participant C as Collègue IA
  participant R as Registre
  A->>E: Demande en langage courant
  E->>C: Tâche
  C->>E: Lire le courrier
  E->>E: Règle : autorisé
  E->>R: Action inscrite
  C->>E: Rédiger le projet dans Docs
  E->>E: Règle : autorisé
  E->>R: Action inscrite
  C->>E: Envoyer au cabinet
  E->>E: Action sensible : visa requis
  E->>A: Carte de validation
  alt L'agent valide
    A->>E: Autoriser
    E->>R: Envoi inscrit, validé par l'agent
  else L'agent refuse
    A->>E: Refuser
    E->>R: Refus inscrit
    E->>C: L'agent a dit non
  end
```

| Bouton à l'écran | Ce qu'il fait |
|---|---|
| **Allow once** (autoriser une fois) | Il le fait cette fois. La prochaine fois, il redemande. |
| **Allow for this conversation** (autoriser pour cette conversation) | Il refait la même action, au même endroit, sans redemander, dans cette conversation seulement. |
| **Always allow here** (toujours autoriser ici) | Il refait la même action partout, sans redemander. La règle est enregistrée dans vos réglages, où vous pouvez la retirer. |
| **Deny** (refuser) | Il ne le fait pas, et sait que vous avez dit non. |

Votre administrateur peut retirer certains choix : pour les envois, par exemple, il peut imposer
« autoriser une fois » à chaque fois. Chaque action reste inscrite au registre, quelle que soit votre
réponse.

Pour un mot de passe à saisir sur un site, le collègue IA ne le fait jamais à votre place : la carte
vous propose **I did it myself** (je l'ai fait moi-même) ou **Don't do it** (ne pas le faire).

## Reprendre la main

**Disponible.** Si le collègue IA bute sur une page de connexion ou une double authentification, il
vous demande de l'aide. Vous prenez le contrôle de son écran, faites l'étape, puis lui rendez la main.
Pendant que vous conduisez, il ne peut rien faire.

## Retrouver ses conversations

**Disponible**, avec une réserve : tant que le lot 2 n'est pas livré, les conversations sont
conservées par un service CopilotKit. **À venir** : elles seront conservées uniquement dans la base
de votre administration. Chaque conversation n'est visible que par vous.

## Messagerie

**À venir.** Le collègue IA pourra chercher, lire, résumer et préparer des brouillons dans votre
messagerie professionnelle. Il ne pourra jamais envoyer un message sans votre validation, ni écrire à
une adresse extérieure à votre organisation.

## Ce que le collègue IA ne fait pas

- Il ne lance une tâche programmée (une « routine ») que si vous l'avez créée ; ces tâches suivent
  des règles propres, fixées par votre administration.
- Il ne voit jamais vos mots de passe ni vos clés : ils restent dans le coffre de l'application.
- Il ne contourne pas les règles fixées par votre administration : une action refusée par une règle
  est refusée, et le registre dit quelle règle l'a bloquée.
