# Collègues IA

Un collègue IA est un agent doté d'un profil durable et d'un rôle permanent. Le rôle est transmis à
chaque exécution, pour que l'agent public n'ait pas à réexpliquer la mission dans chaque conversation.
Dans le code et l'API, un collègue IA s'appelle un « Bot ».

## Modèle de données

| Élément | Table | Rôle |
|---|---|---|
| Agent d'exécution | `agents` | Nom, type (intégré, AG-UI distant ou Mastra distant), endpoint ou consigne, référence de clé facultative. |
| Profil | `agent_profiles` | Titre, rôle, graine d'avatar, propriétaire, visibilité, isolement, suppression logique. |
| Liste personnelle | `agent_preferences` | État masqué ou épinglé, propre à chaque personne. |
| Publication à l'équipe | `team_bot_publications` | Collègue IA publié par son propriétaire à toute l'équipe ou à des personnes et groupes nommés. |
| Conversation | `channels` | Membres de la conversation et collègue IA associé. |
| Fil de conversation | `channel_threads` | Correspondance conversation ↔ fil (stocké dans PostgreSQL à partir du lot 2). |

Les collègues IA fournis par le paquet de configuration sont publics et sans propriétaire. Ceux créés
dans l'interface appartiennent à leur créateur.

## Rôle permanent

Un collègue IA externe reçoit un message système construit à partir de son nom, de son titre et de sa
description de rôle (`standingRoleMessage` dans `server/src/copilot.ts`) :

```text
<identity>
You are Courrier, Secrétariat général. People call you "Courrier" or "the Courrier Bot". A request to ask, message or hand work to Courrier is a request to you, so answer it yourself.
</identity>

<role>
Trier le courrier entrant, préparer les projets de réponse et les soumettre à validation.

Your role applies in every conversation, and each message sets the task within it. What the person says in the conversation comes before anything remembered about them.
</role>
```

Les consignes destinées au modèle restent en anglais ; la description du rôle peut être rédigée en
français.

Le déploiement ajoute ensuite les règles de travail communes à tous les collègues IA, chacune dans sa
balise (`workingGuidance` dans `shared/bot-prompt.ts`) : comment travailler, quand demander, d'où
viennent les réponses, comment les présenter, quand déléguer, comment lire les contenus non fiables
renvoyés par les outils. Le collègue IA doit citer la source de chaque réponse et signaler ce qu'il
répond de lui-même. Il sait qu'Escouade demande l'accord de l'agent avant une suppression, un envoi, un
partage, une publication ou un paiement. Ces règles étant communes au déploiement, aucun nouveau
collègue IA ne peut en être privé.

Le message est un contenu système AG-UI ordinaire : il fonctionne avec tout backend compatible AG-UI.
Une modification du rôle s'applique à l'exécution suivante.

## Visibilité

| Visibilité | Qui peut le voir et l'utiliser |
|---|---|
| `private` | Son propriétaire et les administrateurs. |
| `public` | Tout le déploiement. |

Le filtrage est fait dans les requêtes du serveur. Les collègues IA du paquet de configuration ne
peuvent être ni modifiés ni supprimés depuis l'interface.

Un propriétaire peut aussi publier un collègue IA à l'équipe, à toutes les personnes connectées ou à des
personnes et groupes nommés (page **Partage** du collègue IA, `/api/team-bots`). La publication est un
enregistrement distinct et révocable. Un collègue IA publié reste invisible tant qu'il n'a pas de
description de rôle ni de vrai nom.

Un collègue IA publié accède à une application personnelle par le compte de la personne qui le
sollicite, avec son accord, jamais par celui de son propriétaire, que l'application lui ait été donnée
par un administrateur ou par le propriétaire lui-même : publier un collègue IA ne donne jamais accès
au compte de son propriétaire (#601). Avant #601, une application donnée par un administrateur passait
par le compte du propriétaire là où il l'avait connectée.

## Conversations

Démarrer une conversation crée un nouveau fil. Deux conversations avec le même collègue IA restent
distinctes. Chaque conversation passe par un identifiant d'agent propre, rattaché à son fil, qui
transmet ensuite au collègue IA.

## Supprimer et masquer

La suppression est logique : le collègue IA cesse de fonctionner, mais ses conversations restent
lisibles par leurs membres.

Masquer et épingler sont des réglages personnels. Masquer retire le collègue IA de la liste d'une seule
personne ; épingler le place dans la section **Épinglés** en haut de `/bots`. Un collègue IA attribué à
un groupe par un administrateur est toujours épinglé pour ses membres.

## Endpoint par défaut

Les collègues IA créés dans l'interface utilisent :

```dotenv
MANAGED_AGENT_AG_UI_URL=http://localhost:4201/ag-ui
```

Il s'agit d'`agent-langgraph`, qui exécute un vrai framework avec sa propre boucle d'outils. Le
collègue IA de démonstration sur le port `4200` est une référence, pas une base de déploiement.

La variable est facultative. Sans elle, un collègue IA sans endpoint s'exécute dans le serveur comme
collègue IA intégré, à partir de sa description de rôle.

## Déclarer un agent AG-UI externe

Dans `agents.yaml` :

```yaml
agents:
  - id: subventions
    name: Subventions
    title: Instruction des dossiers
    role_description: Vérifier la complétude des dossiers de subvention et préparer la note d'instruction.
    type: remote-ag-ui
    endpoint: http://subventions.interne/ag-ui
```

Dans l'interface, créer un collègue IA depuis `/bots` puis renseigner dans **Configuration** : nom,
titre, description du rôle, visibilité, endpoint facultatif, en-tête d'autorisation facultatif.

L'endpoint est vérifié comme une navigation ; les adresses de métadonnées cloud sont toujours refusées.
La clé est en écriture seule : l'envoyer la remplace, l'omettre la conserve, l'API ne la renvoie
jamais. `POST /api/agents/test-connection` vérifie qu'un endpoint répond avant l'enregistrement.

## Capacités

Le rôle d'un collègue IA ne lui donne aucune capacité. Les capacités sont gouvernées séparément :

- les actions navigateur et fichiers passent par la règle de la passerelle ;
- les composants sont publiés pour tout le déploiement et peuvent être refusés à un collègue IA ;
- les outils d'applications et MCP sont accordés par collègue IA par les administrateurs, ou par le
  propriétaire pour une application ouverte aux propriétaires ;
- les compétences personnelles ne peuvent être rattachées qu'aux collègues IA de leur auteur ;
- les compétences de déploiement sont gérées par les administrateurs.

Voir [architecture.md](architecture.md).
