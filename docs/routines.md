# Routines

Une routine est une consigne permanente : quelque chose qu'un collègue IA exécute selon un calendrier
au lieu d'attendre qu'on le lui demande. « Chaque jour ouvré à 9 h, résumer les nouveaux courriers de la
nuit » est une routine : elle se déclenche seule tant qu'elle est active, et sa réponse arrive dans une
conversation comme tout autre message du collègue IA.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','actorBkg':'#000091','actorTextColor':'#ffffff','actorBorder':'#000091','signalColor':'#000091','signalTextColor':'#141428','noteBkgColor':'#f6f6f6','noteBorderColor':'#000091'}}}%%
sequenceDiagram
  participant W as Planificateur
  participant S as Serveur Escouade
  participant C as Collègue IA
  participant V as Conversation
  W->>S: routines arrivées à échéance (WORKER_SHARED_SECRET)
  S->>S: droits du créateur de la routine
  S->>C: tour de conversation (initiator = routine)
  C->>S: actions, soumises aux règles et validations
  S->>V: réponse publiée dans la conversation
  Note over S: 10 échecs de suite : routine désactivée et message à l'agent
```

## Créer une routine

Deux voies, qui écrivent par le même appel.

- **Routines, dans le menu.** La page liste toutes les routines de la personne, et **Nouvelle routine**
  ouvre un formulaire : le collègue IA, la consigne, la fréquence (chaque jour, chaque jour ouvré, un
  jour par semaine, un jour par mois ou chaque heure, à une heure locale) et la conversation de
  publication. Le formulaire envoie `POST /api/routines`.
- **Le demander à un collègue IA** dans une conversation : « chaque jour ouvré à 9 h, publie ici le
  point du jour ». Les fréquences que le formulaire ne propose pas (« un mardi sur deux ») passent par
  cette voie. Le même collègue IA peut lister, modifier ou supprimer une routine sur demande.

**Toujours disponible.** Tout collègue IA dispose des outils `create_routine`, `update_routine` et
`delete_routine`. Ils ne peuvent pas être retirés. Un collègue IA demande avant chaque écriture si la
vigilance renforcée est active, et `delete_routine` demande comme toute suppression (voir
[Validations](approvals.md)).

**Objectifs.** Le même outil gère les objectifs d'un collègue IA (`create_goal`, `list_goals`,
`update_goal`, `run_goal`, `pause_goal`, `resume_goal`, `complete_goal`). Un objectif n'a pas de
calendrier propre : il s'exécute sur demande, quand un événement le réveille, ou quand une routine le
lance. Un objectif récurrent n'est jamais clos par l'une de ses exécutions ; seule la personne y met fin.

## Plancher de 15 minutes et plafond de 20 routines

Une routine se déclenche au plus toutes les 15 minutes : un modèle peut être convaincu de tout ce
qu'une phrase décrit, y compris « chaque minute », et le plancher est ce qu'aucune phrase ne contourne.

Une personne a au plus 20 routines actives. En désactiver une libère une place.

## Règle d'usure

Une routine qui échoue publie un seul message : au premier échec après un succès. Dix échecs de suite
désactivent la routine et publient un second et dernier message ; rien ne se déclenche jusqu'à ce
qu'une personne la réactive, ce qui remet le compteur à zéro.

Ce n'est pas une politique de nouvelle tentative : les incidents passagers sont déjà absorbés par la
file de travail. La règle d'usure répond à une autre question : cette routine vaut-elle encore d'être
déclenchée ?

## Échéances manquées ignorées

La prochaine exécution d'une routine est une date, pas une file. Si aucun planificateur ne tournait
pendant un mois, Escouade avance la date sans rien déclencher, au lieu de produire trente résumés
périmés. Un redémarrage du serveur fait perdre au plus l'échéance en cours.

## Le planificateur est indispensable

Le serveur exécute une routine quand on la lui transmet (`/internal/routines/run`), mais ne déclenche
rien seul : c'est le rôle d'un processus distinct. Chaque passage du planificateur est enregistré dans
`routine_sweeps`, et la page Routines signale à une personne qui a des routines qu'aucun planificateur
ne s'est manifesté depuis plus de 15 minutes.

Deux variables :

- **`WORKER_SHARED_SECRET`** : le secret que le planificateur présente au serveur. Sans lui, le serveur
  refuse toute transmission et le planificateur refuse de démarrer.
- **`SERVER_INTERNAL_URL`** : l'adresse du serveur vue depuis le planificateur.

Sur Kubernetes, le chart exécute `fire-routines.ts` en CronJob (`routines.schedule`, actif par défaut)
et génère le secret. En local, `scripts/start.sh` lance un processus qui exécute la même boucle.

## Au nom de qui

Une routine s'exécute au nom de la personne qui l'a créée, ni du collègue IA ni d'un administrateur.
Elle dispose des mêmes droits : elle peut faire la nuit exactement ce que la personne pourrait faire en
tapant la même consigne, et rien de plus. Chaque ligne d'audit qu'elle produit porte
`initiator_kind = routine`, ce qui la distingue d'une action saisie par la personne (voir
[Architecture](architecture.md#ce-qui-a-déclenché-une-exécution)).

Une règle d'action peut refuser à une routine ce qu'elle autorise à une personne, par exemple :

```json
{"mode":"enforce","deny":["initiator.kind == \"routine\" && intent == \"write_tool\""],"allow":["true"]}
```

## Limites actuelles

Pas de vue d'administration des routines des autres personnes ; pas de plafond par déploiement ou par
collègue IA au-delà de celui de la file ; un paquet de configuration ne peut pas encore fournir de
routines.

## Voir aussi

- [Architecture](architecture.md) : la file de travail partagée.
- [Collègues IA](coworkers.md) : profils et conversations.
- [Configuration](configuration.md) : `WORKER_SHARED_SECRET`, `SERVER_INTERNAL_URL`.
