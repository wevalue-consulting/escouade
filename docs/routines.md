# Routines

Une routine est une consigne permanente : quelque chose qu'un collègue IA exécute selon un calendrier
au lieu d'attendre qu'on le lui demande. « Chaque jour ouvré à 9 h, résumer les nouveaux courriers de la
nuit » est une routine : elle se déclenche seule tant qu'elle est active, et sa réponse arrive dans une
conversation comme tout autre message du collègue IA.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/routines-sombre.svg">
  <img src="assets/routines-clair.svg" alt="Une routine : le planificateur transmet l'échéance, le serveur exécute avec les droits du créateur, la réponse est publiée." width="100%">
</picture>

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

## Jamais dans un groupe

Une routine et un objectif publient dans une conversation à une seule personne et un seul collègue IA
([#1861](https://github.com/wevalue-consulting/escouade/issues/1861)). Leur tour tourne dans le fil
personnel de leur propriétaire, que l'écran d'un groupe n'affiche pas : la réponse n'y serait pas lue.

- **Au choix de la conversation.** Le formulaire ne propose pas les groupes et le serveur les refuse
  (`group.direct_only`). Demandée à un collègue IA dans un groupe, la routine a sa propre conversation,
  et l'outil lui demande de le dire. Si le collègue IA a été appelé par un autre, on ne sait pas d'où
  vient la demande : s'il partage un groupe et une seule autre conversation avec la personne, il demande.
- **Toujours une conversation neuve.** Celle que le serveur ouvre porte le nom de la routine ou de
  l'objectif, ou sa consigne raccourcie. « Pour cette conversation » et ce qui a été lu sont rangés par
  fil : un fil neuf n'en porte rien. Elle est ensuite celle de la routine ou de l'objectif ; un accord
  que la personne y donne vaut comme pour une routine créée là.
- **À chaque exécution**, pour ce qui vise déjà un groupe. La première qui en trouve un déplace la
  routine ou l'objectif, dans une seule transaction, puis écrit un avis dans le nouveau fil, une fois. Le
  registre porte ce déplacement pour une routine (`routine.updated`, `cause: "group"`). Si la
  conversation ne peut pas s'ouvrir, l'exécution est sautée, avec sa raison.
- **Tant qu'une exécution attend une réponse** (une validation, par exemple), rien n'est déplacé : elle
  finit dans le fil où elle a commencé, et une conversation neuve redemanderait la même action. Les
  suivantes y tournent aussi, et l'historique dit pourquoi et quoi faire. Un objectif n'est pas déplacé
  non plus pendant qu'une autre de ses exécutions tourne.
- **Un premier tour refusé avant de commencer** (budget atteint, par exemple) n'a pas de fil où écrire
  l'avis : il est écrit après l'exécution suivante.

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

En local, `scripts/start.sh` lance un processus qui exécute la même boucle. En production, un
ordonnanceur externe lance `fire-routines.ts` (voir [Déploiement](deployment.md#contenu-de-limage)).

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
