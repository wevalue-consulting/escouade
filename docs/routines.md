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
personnel de leur propriétaire, que l'écran d'un groupe n'affiche pas : personne n'y lisait la réponse.
La personne choisit donc elle-même où ils publient ; le serveur n'ouvre ni ne déplace rien à sa place.

- **Au choix de la conversation.** Le formulaire ne propose pas les groupes et le serveur les refuse
  (`group.direct_only`). Demandés à un collègue IA dans un groupe, ils ne sont pas créés : l'outil lui
  donne les conversations directes de la personne avec lui, titre et identifiant, à lui proposer. Ce
  n'est vrai que si elle est seule à lire la conversation d'où vient la demande (`seuleALire`) : sinon, ou
  dans le doute, il n'en reçoit aucune et l'invite à redemander dans la sienne. Si le
  collègue IA a été appelé par un autre, on ne sait pas d'où vient la demande : s'il partage un groupe
  avec la personne, il demande où publier.
- **Ce qui vise déjà un groupe s'arrête à l'exécution suivante.** Aucun tour ne part. La routine ou
  l'objectif passe en pause, l'exécution est `skipped` avec sa raison, et rien n'est écrit dans le
  groupe. Le registre porte la pause d'une routine (`routine.enabled_changed`, `cause: "group"`). Il ne
  se réactive pas tant que sa conversation est un groupe.
- **La personne choisit** sur la page des routines, sur celle des objectifs ou dans « Vous attendent » :
  `PUT /api/routines/:id/conversation` et `PUT /api/responsibilities/:id/conversation` changent la
  conversation et remettent en marche, en une fois. Une routine ou un objectif qu'elle avait mis en pause
  elle-même porte l'avis sur sa page, mais n'attend rien d'elle.
- **Un événement qui réveille un objectif arrêté** par cette règle laisse une exécution `skipped` dans
  son historique, avec la même raison : il est manqué, et cela se voit.
- **Une exécution qui attend une réponse** (une validation, par exemple) finit dans le fil où elle a
  commencé. Tant qu'elle attend, la routine ou l'objectif ne quitte pas le groupe (`routine.run_waiting`,
  `goal.run_open`) : l'exécution suivante redemanderait la même action ailleurs. Mais une exécution peut
  rester en attente d'une demande qui n'existe plus, et la personne garde une issue :
  - pour une routine, la page propose **Publier ici quand même** (`evenIfWaiting`). L'exécution qui attend
    reste ouverte, dans son fil : si la personne y répond, elle finit là ;
  - pour un objectif, elle le termine et en crée un autre. Ses exécutions se reprennent dans son fil du
    moment : le changer sous l'une d'elles perdrait la réponse. Une exécution en cours compte aussi.
- **Un groupe réduit à un seul collègue IA** (les autres ont été supprimés) reste un groupe s'il a
  plusieurs personnes. Le formulaire peut encore le proposer ; le serveur le refuse avec sa phrase.

Pour les trouver avant une mise à jour, voir le
[guide des administrateurs](guide/administrateurs.md#tâches-et-objectifs-qui-visent-un-groupe).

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
