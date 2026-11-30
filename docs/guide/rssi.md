# Guide du RSSI

Cette page dit ce qu'Escouade garantit, comment le vérifier, et ce qui reste à livrer. Elle sert de
base au dossier d'homologation.

## Ce qui sort du déploiement

```mermaid
flowchart LR
  subgraph dedans["Reste dans le déploiement"]
    conv["Conversations<br/>après le lot 2"]
    reg["Registre d'audit"]
    sec["Secrets chiffrés"]
    fic["Fichiers des collègues IA"]
  end
  subgraph etat["Services de l'État"]
    alb["Albert : requêtes aux modèles"]
    pcn["ProConnect : connexion"]
  end
  subgraph coupe["Coupé"]
    tel["Télémétrie CopilotKit"]
    cdn["CDN public de l'interface générative"]
  end
  subgraph avenir["À désactiver"]
    cou["Courtiers Composio, Arcade"]
    ses["Amazon SES"]
    int["CopilotKit Intelligence<br/>jusqu'au lot 2"]
  end
```

| Flux | État |
|---|---|
| Télémétrie vers l'éditeur d'origine (CopilotKit, via Segment et PostHog) | **Coupée dans le code.** `server/src/sovereign-defaults.ts` est chargé avant tout le reste du serveur et force la désactivation ; aucune variable d'environnement ne la rallume. |
| Interface générative chargeant du code depuis un CDN public | **Coupée** par le profil souverain (`OPENBOT_GENERATIVE_UI=false`). |
| Appels aux modèles | Vers **Albert** (DINUM) ou vers l'instance que vous désignez. Aucun autre fournisseur n'est configuré. |
| Identité | Vers **ProConnect** (DINUM) uniquement. |
| Conversations | **Encore vers CopilotKit Intelligence** tant que le lot 2 n'est pas livré. Après le lot 2 : dans la base PostgreSQL du déploiement uniquement. |
| Connecteurs d'applications par courtier (Composio, Arcade) | **À désactiver** : services tiers d'éditeurs américains. Le fork les remplace par des connecteurs hébergés dans le déploiement. |
| Réception de mails par Amazon SES | **À désactiver** : service d'Amazon Web Services. |

## Ce qu'un collègue IA peut faire

```mermaid
flowchart TD
  act["Action demandée par un collègue IA"] --> deny{"Une règle deny est vraie ?"}
  deny -->|"oui"| refus["Refusée et inscrite<br/>avec la règle en cause"]
  deny -->|"non"| allow{"Une règle allow est vraie ?"}
  allow -->|"non"| refus
  allow -->|"oui"| sens{"Action sensible ?<br/>supprimer, envoyer, partager,<br/>publier, payer, identifiants"}
  sens -->|"non"| ok["Exécutée et inscrite"]
  sens -->|"oui"| visa{"Visa de l'agent"}
  visa -->|"autorise"| ok
  visa -->|"refuse"| refus
  err["Règle mal écrite"] -.->|"refuse par défaut"| refus
```

- **Isolation** : chaque collègue IA travaille dans son propre conteneur (navigateur, fichiers,
  terminal). Sur Kubernetes, chaque poste peut tourner dans un pod isolé ; sous Docker, l'exécution
  sous gVisor est possible (`COMPUTER_RUNTIME=runsc`).
- **Refus par défaut** : toute action passe une règle (CEL) avant exécution. Les règles de refus
  passent en premier ; sans règle d'autorisation, rien n'est permis ; une règle cassée refuse.
- **Outils inconnus** : un outil d'un serveur MCP que le déploiement ne connaît pas est traité comme
  une écriture.
- **Actions sensibles** : supprimer, envoyer, partager, publier, payer, modifier des identifiants
  demandent toujours une validation. L'administrateur peut imposer la validation à chaque fois, ou
  interdire au collègue IA de faire l'action.
- **Secrets** : stockés chiffrés, jamais renvoyés par l'API, jamais montrés au modèle. Le registre
  note qu'un secret a été demandé et sa longueur, pas sa valeur.
- **Tâches programmées** : une routine agit avec les accès de la personne qui l'a créée, y compris en
  son absence. Le registre distingue ces actions (`initiator.kind`), et une règle peut les restreindre,
  par exemple `initiator.kind == "routine" && intent == "write_tool"`. **À venir** : délégation
  ProConnect limitée à la session de l'agent pour l'accès aux services de l'État.

## Le registre d'audit

- Chaque action permise, refusée ou échouée est inscrite, avec l'agent, le collègue IA, la règle
  appliquée et ce qui a déclenché l'action (une personne ou une routine).
- Les fichiers apparaissent avec leur chemin et leur taille, jamais leur contenu.
- Les prises de contrôle par un agent sont inscrites (`computer.control_taken`,
  `computer.control_released`).
- Le registre est en ajout seul dans la base : une contrainte empêche de modifier ou supprimer une
  ligne.
- Export JSON ou CSV depuis **Admin → Audit**, avec les filtres de la liste.

## Ce qu'il faut vérifier soi-même

- Les règles d'action du déploiement (**Admin → Boundaries**) : partir de `dry-run`, lire le registre,
  puis passer en `enforce`.
- Les domaines admis à la connexion (`SIGNIN_ALLOWED_EMAIL_DOMAINS`).
- La politique réseau des postes des collègues IA (sorties autorisées), décrite dans
  `docs/configuration.md`.
- L'absence de variables `COMPOSIO_*`, `ARCADE_*` et `OPENBOT_INBOUND_EMAIL_*` dans l'environnement.

## À venir

- Lot 2 : conversations conservées uniquement dans la base du déploiement.
- Désactivation par défaut des courtiers de connecteurs et de la réception par Amazon SES.
- Connecteur de messagerie hébergé dans le déploiement (IMAP/SMTP, Exchange), envoi soumis à
  validation, refus de tout destinataire extérieur à l'organisation.
- Dossier d'homologation type, réseau fermé par défaut.
