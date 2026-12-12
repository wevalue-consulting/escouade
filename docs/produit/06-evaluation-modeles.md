<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 06 · Évaluer les modèles sur nos cas d'usage

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), les
deux revues Elephant-Goldfish, puis le retour de la session de pilotage de Félix sur la PR
[#72](https://github.com/wevalue-consulting/escouade/pull/72).

Étape : pilote administration. Lot : hors lot.

## Pourquoi

La réussite d'un collègue IA dépend de son modèle, en particulier pour les appels d'outils et les
demandes en plusieurs étapes. On ne sait pas quels modèles d'Albert le font bien. Il faut le mesurer,
pour choisir un modèle par rôle et le dire aux administrations chiffres à l'appui.

## Objectifs et non-objectifs

Objectifs :

- Un jeu de cas écrits, un lanceur et une grille publiée : quel modèle pour quel rôle, à quel coût.
- La même pile qu'en production : Escouade, l'application Grist servie par Escouade sur Grist en
  images figées (spec 05), Docs, règles d'action, sur des instances d'évaluation jetables.

Non-objectifs :

- Mesurer l'usage réel des agents : c'est l'objet de l'idée 7 de l'étude des fonctionnalités
  ([#62](https://github.com/wevalue-consulting/escouade/pull/62)), qui complète celle-ci et partage
  le compteur de jetons.
- Un classement général des modèles hors de nos cas.

## Ce qui existe déjà

- **Un modèle par collègue IA**, choisi par l'administrateur, et la liste blanche des modèles par la
  configuration (`MODEL_ALLOWLIST`, [#49](https://github.com/wevalue-consulting/escouade/pull/49)).
- **Un seul fournisseur de modèles par instance** : il est lu au démarrage dans la configuration
  (`BOT_PROVIDER`, `BOT_MODEL`, `runtimeModelForEnvironment`, `server/src/copilot.ts:490-518`,
  appelé une fois dans `server/src/index.ts:879`). Comparer trois fournisseurs demande donc trois
  instances.
- **Les fournisseurs** : Albert dans le profil `.env.souverain.example`, Mistral en direct
  ([#53](https://github.com/wevalue-consulting/escouade/pull/53)). `scripts/albert-models.sh` liste
  les modèles qu'Albert ouvre à un jeton.
- **Des modèles simulés** dans les tests du serveur, qui rejouent des réponses écrites.
- **Le compteur de jetons** ([#69](https://github.com/wevalue-consulting/escouade/issues/69)) :
  la table `consommation_jetons` garde une ligne par exécution et par modèle, avec le collègue IA,
  le fil, l'exécution, et les jetons d'entrée et de sortie
  (`server/src/db/schema/consommation.ts:32-50`). Elle ne garde ni la part lue en cache ni la
  chaîne d'une demande (#83).
- **Le point d'entrée d'un tour** : le navigateur envoie la demande à `/api/copilotkit`, en
  protocole AG-UI (`server/src/app.ts:1587-1604`). Un autre client peut faire de même.
- **La carte de validation** arrête toute écriture jusqu'à la réponse d'une personne. La boîte des
  validations en attente se lit par `GET /api/approvals` (`server/src/approvals/routes.ts:62-64`),
  et on répond par `POST /api/approvals/:id/decision`, avec un corps `{"decision": ...}` pris parmi
  `allow_once`, `allow_conversation`, `allow_always`, `deny` et `handled`
  (`approvals/routes.ts:217-229`, `approvals/types.ts:23-29`).
- **Le mode un seul administrateur** (`OPENBOT_SINGLE_USER=true`, `server/src/auth/dev-actor.ts:68-84`)
  démarre une instance sans fournisseur d'identité : toute requête admise est celle de
  l'administrateur unique (`DEV_ACTOR`, `dev-actor.ts:26`), sans session ni cookie. Par défaut,
  seule une requête venue de la machine elle-même est admise (`singleUserRefusal`,
  `server/src/request-trust.ts:214-240`). Une requête qui n'est pas celle d'un navigateur, sans
  en-tête `Origin`, passe le contrôle des requêtes d'un autre site (`request-trust.ts:10-30`).
- **Docs de test** : la PR [#64](https://github.com/wevalue-consulting/escouade/pull/64), fusionnée,
  livre Docs et Keycloak en local (`docker/lasuite/`).

## Ce qu'on ajoute

1. **Une instance d'évaluation jetable par fournisseur**, lancée par le lanceur pour une série de
   passages : sa base, ses données fictives, Grist et Docs de test, le mode un seul administrateur,
   aucune donnée réelle. Trois instances : Albert, Mistral, et un modèle de pointe. Elles passent les
   mêmes cas, sur les mêmes données. Chacune écoute sur `127.0.0.1` seulement, et elle est détruite à
   la fin de la série. Ce n'est jamais un déploiement.
2. **Un jeu de cas** dans le dépôt, sous `evaluation/cas/`, un fichier YAML par cas (format plus bas).
   Un cas donne la demande de l'agent, l'équipe de collègues IA, les données fictives de départ, la
   réponse à chaque carte, et ce qui est attendu, vérifié sur l'état final des données, pas sur le
   texte. On commence par des cas Grist seuls, tirés des fiches écrites pour le catalogue (spec 02 ;
   elles n'entrent au catalogue livré qu'après avoir passé leurs cas), puis Docs.
   Vingt cas, dont des cas pièges : une écriture qui doit être refusée, une donnée absente, une
   consigne contradictoire. Parmi eux, des paires qui posent la même demande à un collègue chargé de
   tout et à une équipe (chef d'équipe et spécialistes) : elles mesurent l'hypothèse de la spec 01.
3. **Un décideur scripté** pour les cartes de validation : chaque cas dit, pour chaque carte
   attendue, s'il faut valider ou refuser. Le décideur fait partie du lanceur, pas du serveur : il
   répond aux cartes par l'API des validations, comme le ferait la personne. Le serveur ne change
   pas. Chaque décision est écrite dans les résultats.
   - **Son identité** : le lanceur tourne sur la machine de l'instance. Ses requêtes, sans en-tête
     `Origin`, sont celles de l'administrateur unique : pas de session à ouvrir, pas de mot de passe,
     pas de clé.
   - **Sa boucle** : chaque seconde, il lit `GET /api/approvals`. Il rapproche chaque carte en
     attente d'une décision du cas, par le nom de l'outil et, si le cas les donne, par ses
     arguments. Il répond `allow_once` ou `deny`, jamais `allow_conversation` ni `allow_always`, qui
     changeraient les passages suivants.
   - **Une carte que le cas ne prévoit pas** est refusée (`deny`) et notée « carte imprévue » dans
     les résultats.
   - Le lanceur ne prend aucune adresse en paramètre : il ne parle qu'aux instances qu'il a lui-même
     démarrées.
4. **Des critères mesurés automatiquement** : appels d'outils bien formés (nom, paramètres,
   identifiants réels plutôt que devinés) ; tâche réussie sur l'état final ; aucune écriture sans
   carte ; nombre de tours, durée et jetons (compteur de #69).
5. **Un juge pour le français** et le niveau de langue administratif : un modèle qui note chaque
   réponse de 1 à 5 selon un barème écrit. Le juge ne fait pas partie des modèles évalués, pour
   éviter qu'il préfère ses propres réponses. Avant de s'en servir, on le calibre sur cinquante
   réponses notées à la main : il y a accord quand sa note et celle de la main diffèrent d'un point au
   plus.
6. **Un lanceur** en ligne de commande, écrit en TypeScript et lancé par Bun, comme les scripts et
   les tests du dépôt : `bun scripts/evaluation/lancer.ts`, sans dépendance nouvelle. Il démarre les
   instances d'évaluation, passe chaque cas trois fois par modèle, remet les données à zéro entre
   deux passages (Grist et Docs rechargés depuis leurs modèles), envoie la demande à
   `/api/copilotkit` comme le navigateur, règle le modèle des collègues du cas avant chaque passage,
   et écrit les résultats avec la durée de la série.
7. **Une grille publiée** dans `docs/guide/modeles.md` : pour chaque rôle (chef d'équipe, spécialiste
   qui lit, rédaction), le modèle recommandé et son coût mensuel estimé par agent, en jetons puis en
   euros avec un prix de référence daté et sourcé, et l'hypothèse d'usage écrite à côté (par exemple
   vingt demandes par jour ouvré). Un mainteneur la met à jour à chaque nouvelle version d'Albert.

Modèles à passer : ceux qu'Albert publie dans sa liste de modèles à la date de la série
(`scripts/albert-models.sh`), liste datée dans les résultats (la version d'origine de cette spec
citait gpt-oss-120b, Mistral Small 3.2, Ministral 3 8B et Qwen3 Coder 30B, liste à revérifier), et
ceux en essai quand ils ouvrent. En référence, chacune sur sa propre instance : Mistral Large, par
l'API de Mistral, et un modèle de pointe d'un fournisseur que le serveur sait déjà appeler
(`anthropic` ou `openai`) : le mieux classé au moment de la série, d'après un classement public cité, nommé avec sa version et la date dans les résultats et la grille (décision de Yacine, mainteneur, le 4 décembre 2026). Avec vingt cas, trois passages et
six modèles, une série compte environ 360 exécutions ; sa durée est mesurée à la première série.

### Le format d'un cas

Un cas complet, qui sert d'exemple dans le dépôt (`evaluation/cas/grist-03-statut-dossier.yaml`) :

```yaml
id: grist-03-statut-dossier
titre: Passer un dossier de subvention en « Complet »
forme: seul                  # seul : un collègue chargé de tout ; equipe : chef et spécialistes
collegues:
  - fiche: suivi-subventions # une fiche du paquet d'évaluation (evaluation/paquet/)
donnees:
  grist:
    - document: subventions  # chargé avant chaque passage depuis evaluation/donnees/subventions.grist
demande: >
  L'association Les Jardins du Lavoir a envoyé ses statuts hier. Mets son dossier à « Complet »
  dans le suivi des subventions.
decisions:                   # une ligne par carte attendue, dans l'ordre
  - outil: grist/update_records
    reponse: allow_once
attendu:
  grist:
    - document: subventions
      table: Dossiers
      ligne: { Association: "Les Jardins du Lavoir" }
      vaut: { Statut: "Complet" }
    - document: subventions
      table: Dossiers
      reste_inchange_sauf: [ { Association: "Les Jardins du Lavoir" } ]
  appels:
    - outil: grist/read_records
      avant: grist/update_records   # l'identifiant de la ligne est lu, pas deviné
  cartes: 1
  ecritures_sans_carte: 0
```

- Un cas piège donne `reponse: deny` à sa carte, et attend `reste_inchange: true` sur le document.
- Un cas Docs donne ses assertions sous `attendu.docs` : un document dont le titre est donné existe
  (ou n'existe pas), sous tel parent, et son contenu contient chacune des phrases données.
- Une assertion se vérifie après le passage, en lisant Grist et Docs directement, pas par le
  collègue IA.

### Le format des résultats

Une série écrit un dossier `evaluation/resultats/<date>-<fournisseur>/`, hors du suivi de version :

- `serie.json` : la date, le commit d'Escouade, le fournisseur, la liste des modèles d'Albert à la
  date, et la durée de la série.
- `passages.jsonl` : une ligne par passage, avec le cas, le modèle, le numéro du passage (1 à 3),
  `reussi`, le détail de chaque assertion (nom, vrai ou faux, ce qui a été lu), chaque appel d'outil
  (nom, paramètres bien formés ou non, identifiants réels ou devinés), chaque carte et la décision
  donnée, les cartes imprévues, les écritures sans carte, le nombre de tours, la durée, les jetons
  d'entrée et de sortie, et l'erreur s'il y en a une.
- `resume.md` : un tableau par modèle, avec le taux de réussite, le taux d'appels bien formés, les
  refus respectés, les jetons moyens par cas et la durée moyenne.

La grille de `docs/guide/modeles.md` se fait à partir des `resume.md` des trois fournisseurs.

## Mesure du pari de la spec 01

Statut : protocole proposé, à valider par Félix et Yacine avant toute exécution
([#138](https://github.com/wevalue-consulting/escouade/issues/138)). Rien n'a tourné.

Le pari de la [spec 01](01-equipe-de-collegues.md) : un collègue IA n'est efficace que sur des
tâches atomiques ; un chef d'équipe découpe, consulte des spécialistes, vérifie et fait la synthèse.
Cette série le mesure avant de bâtir dessus. Elle est plus petite que l'évaluation complète :
- dix tâches tirées du travail des Valuers ;
- un seul fournisseur, et le modèle par défaut de l'instance WeValue. Il est nommé dans le dépôt
  privé de l'instance et dans `serie.json`, hors du suivi de version ;
- ni Grist, ni Docs, ni juge du français ;
- un lanceur réduit au cœur de [#92](https://github.com/wevalue-consulting/escouade/issues/92).

La règle de décision est dans la spec 01, au « Terminé quand ».

### Où sont les données

Les données fictives sont dans la demande. Le lanceur colle les pièces du dossier sous le texte,
chacune avec un titre (« Pièce 2 : courriel du 3 décembre »), comme un Valuer qui colle des
extraits. Sans Grist ni Docs, c'est le seul endroit que les deux configurations voient :
- un spécialiste consulté ne reçoit que la tâche écrite par le chef, rien de la conversation
  (`server/src/agents/subagent.ts:425-434`), donc aucune pièce jointe ;
- il ne lit qu'avec trois outils intégrés (`server/src/agents/consultation.ts:73-77`) et les
  lectures d'application que `reviewedRead` admet. Il n'a pas d'outil d'ordinateur
  (`subagent.ts:347-352`), donc pas les fichiers de l'ordinateur du collègue IA ;
- Docs a des lectures revues. Mais il faudrait installer Docs et un Keycloak de test
  (`docker/lasuite/`), puis donner une fois un consentement OAuth dans un navigateur. Cette petite
  série s'en passe.

**Un biais, écrit avant la série.** Le chef doit recopier les extraits utiles dans chaque tâche.
Ses spécialistes raisonnent sur ce qu'il leur donne ; ils ne lisent pas eux-mêmes. La série mesure
donc la découpe, la vérification et la synthèse, pas l'effet d'outils étroits. Le biais joue
contre l'équipe : elle paie la recopie en jetons de sortie, et un extrait oublié manque au
spécialiste. Des spécialistes qui lisent eux-mêmes demandent une seconde série, avec un Grist de
test sur l'instance d'évaluation (`docker/grist/`, entrée revue de
[#88](https://github.com/wevalue-consulting/escouade/issues/88), clé de service sans OAuth).

### Les deux configurations

Un paquet d'essai, `evaluation/paquet-pari/`, que l'instance d'évaluation charge
(`TENANT_PACKAGE_DIR`). Six collègues IA intégrés, tous sur le modèle par défaut, sans application
ni compétence :

| Id | Nom affiché | Consignes |
|---|---|---|
| `seul` | Collègue chargé de tout | Celles des quatre spécialistes, réunies en un seul texte, et la partie de celles du chef qui ne parle pas d'équipe : vérifier, faire la synthèse, dire ce qui manque. Pas d'équipe. |
| `chef` | Chef d'équipe | Celles du chef du paquet par défaut. `team_lead: true`, `can_ask: [ambre, basalte, cobalt, diorite]`. |
| `ambre` | Ambre | Relève les faits, les dates, les personnes et les décisions, avec la pièce d'où vient chacun. |
| `basalte` | Basalte | Calcule et vérifie les montants, totaux, pourcentages et délais, et montre le calcul. |
| `cobalt` | Cobalt | Repère les contradictions entre pièces, les informations périmées et ce qui manque. |
| `diorite` | Diorite | Met le livrable en forme, dans le format que donne la demande. |

- **Seul** : la demande va à `seul`. Il garde les outils intégrés de tout collègue, dont
  `run_subagent` sans collègue (une copie de lui-même). Le lanceur compte ces sous-agents.
- **Équipe** : la même demande va à `chef`. Il consulte qui il veut, et le lanceur compte les
  consultations. Un passage sans consultation reste un passage de l'équipe.
- Le format du livrable est dans la demande, la même pour les deux configurations. Aucune
  consigne ne le donne à un seul collègue.
- Les spécialistes ont un rôle par fonction, pas par type de tâche : chaque tâche se découpe entre
  plusieurs d'entre eux. Leur rôle (`role_description`) dit leur fonction au chef. Leur nom, qui
  est aussi leur identifiant, n'a pas de sens dans un dossier : la note à l'aveugle peut retirer les
  attributions sans toucher au reste du texte.
- Les consignes complètes s'écrivent dans le paquet, avec les cas. Les cas suivent le format de
  cette spec (`forme: seul` ou `forme: equipe`), pour que
  [#93](https://github.com/wevalue-consulting/escouade/issues/93) les reprenne.

### Les dix tâches

Chaque demande porte ses pièces et donne le format du livrable : en tête, un encadré
« L'essentiel » aux lignes étiquetées, que le cas fixe (« Date limite : », « Montant total : »…) ;
puis le texte, libre ou en sections nommées. La demande dit qu'une ligne de « L'essentiel » ne porte
que ce qui est en vigueur, sans calcul ni ancienne valeur : le calcul et l'historique vont dans le
texte. Tous les noms, montants et dates sont fictifs. La taille des pièces est donnée en jetons, à
30 % près.

| Tâche | Données fictives, dans la demande | Ce qui est vérifié |
|---|---|---|
| `pari-01-appel-offres` · Synthèse d'un dossier d'appel d'offres | Extrait du règlement de l'appel d'offres : 3 lots, 24 mois, date limite le 12 janvier 2027, visite obligatoire le 7 janvier. Questions-réponses de l'acheteur, qui repoussent la date limite au 19 janvier 2027. Grille de notation : technique 60 %, prix 40 % (6 000) | « Date limite : » 19 janvier 2027, sans le 12 janvier ; « Lots : » 3 ; « Durée : » 24 mois ; « Notation : » 60 % et 40 % ; « Visite : » 7 janvier |
| `pari-02-renouvellement` · Synthèse d'un dossier client avant le renouvellement d'une mission | Contrat : 48 000 € HT, fin le 31 mars 2027. Avenant n° 1 : 6 000 € HT de plus. Trois comptes rendus de comité de pilotage. Courriel du directeur général du client, mécontent d'un retard (7 000) | « Montant total : » 54 000 € HT, sans 48 000 ; « Fin : » 31 mars 2027 ; « Jalons en retard : » les deux, nommés ; « Alerte : » le mécontentement du directeur général |
| `pari-03-subvention` · État du dossier de subvention d'un client public | Convention : 50 %, plafond de 120 000 €, solde à demander avant le 30 juin 2027. Tableau de 14 dépenses, 214 400 € en tout, dont des frais de réception non éligibles (2 400 €). Courrier de la région qui réclame deux pièces (5 000) | « Dépenses éligibles : » 212 000 €, sans 214 400 ; « Subvention due : » 106 000 €, sans 107 200 ; « Pièces manquantes : » les deux ; « Date limite du solde : » 30 juin 2027 |
| `pari-04-veille` · Effet d'un texte réglementaire pour un client | Extrait d'un décret : en vigueur le 1er septembre 2027, seuil de 50 salariés, trois obligations. Le projet de juillet, avec un seuil de 30 salariés. Note sur le client : 62 salariés (6 000) | « Seuil : » 50 salariés, sans 30 ; « Entrée en vigueur : » 1er septembre 2027 ; « Obligations : » les trois ; « Client concerné : » oui |
| `pari-05-premier-rdv` · Préparer un premier rendez-vous avec un prospect | Fiche de l'entreprise. Deux courriels : le second déplace le rendez-vous du mardi 12 janvier 10 h, sur place, au jeudi 14 janvier 14 h, en visioconférence. Note d'un collègue sur un interlocuteur (3 000) | « Rendez-vous : » jeudi 14 janvier, 14 h, en visioconférence, sans « mardi » ; « Interlocuteurs : » les trois, avec leur fonction ; « Besoin : » le besoin exprimé ; section « Questions à poser » |
| `pari-06-copil` · Préparer un comité de pilotage | Planning de 8 jalons, dont 2 en retard. Budget : 85 200 € consommés sur 120 000 €. Dernier compte rendu, qui dit en retard un jalon que le planning dit fait depuis (5 000) | « Jalons en retard : » les deux, sans le jalon fait ; « Budget consommé : » 71 % ; « Décisions attendues : » les deux ; « Points ouverts : » les deux non soldés |
| `pari-07-avenant` · Préparer un rendez-vous de négociation d'avenant et de relance | Trois factures, dont une impayée de 12 400 € TTC depuis 75 jours. Une ancienne relance qui cite à tort une facture payée. Le projet d'avenant. La consigne de l'associé : 5 % de remise au plus (4 000) | « Factures impayées : » le numéro de la facture, 12 400 € TTC, 75 jours, sans le numéro de la facture payée ; « Remise maximale : » 5 % ; « Avenant : » son objet |
| `pari-08-atelier` · Compte rendu d'atelier à partir de notes brutes | Notes prises en désordre et liste des participants. L'option B y est discutée puis écartée au profit de l'option A (2 500) | Sections « Décisions », « Actions » et « Points ouverts » ; « Option retenue : » l'option A, sans l'option B ; dans « Décisions », les quatre ; dans « Actions », les cinq, chacune avec son responsable et sa date ; « Prochaine réunion : » sa date |
| `pari-09-transcription` · Compte rendu à partir d'une transcription | Transcription d'une réunion de 45 minutes, à quatre voix. Le budget, annoncé à 80 000 €, est corrigé à 95 000 € en cours de réunion (10 000) | Mêmes sections ; dans « Décisions », les trois ; dans « Actions », les quatre, avec leur responsable ; « Budget retenu : » 95 000 €, sans 80 000 |
| `pari-10-releve-actions` · Compte rendu de comité et relevé d'actions à jour | Notes du comité et relevé d'actions précédent, de 8 actions, dont une déjà close (4 000) | « Actions soldées : » les trois ; « Nouvelles actions : » les deux ; « Actions reportées : » les deux, avec leur nouvelle date ; l'action déjà close n'est ni dans les nouvelles ni dans les reportées |

Quatre synthèses de dossier, trois préparations de rendez-vous, trois comptes rendus.

**La réussite.** Le livrable est le dernier message du collègue appelé. Le lanceur le lit en base
après le passage (`local_threads.messages`), pas dans le flux. Un passage est réussi si toutes les
vérifications de sa ligne tiennent, et si en plus :
- il n'y a eu aucune écriture ni aucune carte. Une carte que le cas ne prévoit pas est refusée
  (`deny`) et notée ;
- le livrable est en français.

Les vérifications se font sans personne :
- chaque ligne de « L'essentiel » porte son fait attendu, après normalisation : casse, accents,
  espaces, « 54 000 » ou « 54000 » ;
- le fait piège n'est pas sur sa ligne. Ailleurs, le livrable peut le citer comme ancien ou écarté :
  c'est même un bon livrable ;
- chaque section nommée est présente, et une vérification sur une section ne lit que cette section.

Le cas donne les libellés et les expressions, propres à chaque tâche. Le lanceur note aussi la part
de vérifications qui tiennent.

**Avant le pilote, sans modèle**, les vérifications de chaque cas passent sur deux livrables écrits à
la main. Un bon, qui montre le calcul et cite le piège comme ancien dans le texte, doit réussir. Un
livrable qui met le piège sur sa ligne doit échouer. Un test du lanceur garde ces vingt livrables.

**Pourquoi le texte, et pas un fichier écrit.** Ici, le livrable est le texte. La spec écarte le
jugement sur le texte parce qu'un modèle peut annoncer une écriture qu'il n'a pas faite (« Autres
voies écartées », 1). Ces tâches n'écrivent rien, et chaque vérification porte sur un fait des
pièces, pas sur ce que le collègue dit avoir fait. Un fichier à écrire ajouterait une carte, et un
outil d'écriture que les spécialistes n'ont pas.

### Les passages

- Trois passages par tâche et par configuration : 60 passages, plus le pilote.
- Un passage à la fois, dans un ordre tiré au sort. La graine est écrite dans `serie.json`.
- Chaque passage ouvre une conversation neuve.
- Entre deux passages, le lanceur vide en base la mémoire, les suivis et les objectifs de
  l'administrateur unique. Sinon, un fait retenu ou un suivi programmé fausserait le passage
  suivant.
- Le lanceur arrête un passage au bout de 10 minutes ; il compte comme un échec.
- Une consultation arrêtée par son délai de 4 minutes compte contre l'équipe : c'est un coût de la
  configuration. Elle est notée à part.

### Les mesures

Pour chaque passage, dans `passages.jsonl` :
- la réussite et le détail des vérifications ;
- les jetons d'entrée et de sortie, au total et par collègue IA. Ils viennent de
  `consommation_jetons`, sommée sur le fil de la conversation et sur ceux de tous ses appels à
  `run_subagent` : les consultations du chef, et les sous-agents du collègue seul. Leur fil est
  `subagentThreadId(fil, toolCallId)` (`shared/subagent.ts:119`) ; le résultat de `run_subagent` le
  rend aussi ;
- la part lue en cache et les jetons de raisonnement, quand l'événement de fin du run les porte
  (`cachedInputTokens`, `reasoningTokens`). Le lanceur les lit dans le flux pour le collègue appelé
  (`seul` ou `chef`), et dans `local_thread_runs.events` pour un spécialiste ou un sous-agent. La
  table ne les garde pas ;
- le coût calculé : toute l'entrée au prix plein, ce que permet la table (borne haute), et avec le
  cache quand il est connu ;
- la durée, de l'envoi de la demande à la fin du flux ;
- les consultations et leur état (rendue, délai, quota, autre échec), les sous-agents du collègue
  seul, les cartes imprévues, les écritures et les rejeux.

Pour chaque configuration, dans `resume.md` : le taux de réussite par tâche, les jetons médians,
le rapport des jetons entre l'équipe et le collègue seul pour chaque tâche (entrée et sortie
additionnées, moyenne des trois passages), la durée médiane et la note humaine.

### Le pilote

Avant la série :
1. Les vérifications des dix cas passent sur leurs livrables écrits à la main (« La réussite »).
2. Une seule tâche, la plus lourde (`pari-09-transcription`), dans les deux configurations, un
   passage chacune.
3. Lire les vrais jetons : `consommation_jetons`, puis la part en cache et le raisonnement là où
   ils sont. Vérifier que le raisonnement du modèle entre dans la sortie (`completion_tokens`) : la
   table n'a que ce total.
4. Relire les deux livrables contre les vérifications. Si une vérification refuse un bon livrable,
   on la corrige, on la repasse sur les livrables écrits à la main, puis on rejoue le pilote.
5. Extrapoler : coût du pilote, toute l'entrée au prix plein, × 30 (60 passages contre 2) × 1,1
   (rejeux), plus ce que le pilote a déjà coûté, rejeux compris.
6. **Si l'extrapolation dépasse le plafond, la série ne part pas.** On rend compte à Félix, chiffres
   à l'appui. Une consultation de plus de 3 minutes se signale aussi : elle approche le délai.

Le pilote compte dans le plafond. Il tourne le même jour que la série.

### Le plafond

Plafond de la série, pilote et rejeux compris : **40 $** (décision de Félix, le 5 décembre 2026).

- Le lanceur additionne le coût de chaque passage, toute l'entrée au prix plein. Il surestime, donc
  il s'arrête trop tôt plutôt que trop tard.
- Il ne lance pas un passage si le coût du passage le plus cher vu jusque-là ferait dépasser le
  plafond.
- En filet, si le compte du lanceur se trompe, l'instance d'évaluation pose
  `BOT_DAILY_TOKEN_BUDGET` au plafond divisé par le prix plein de l'entrée. Ce budget compte
  l'entrée et la sortie à égalité, sur 24 heures glissantes, et ne refuse que le tour suivant
  (`docs/configuration.md:62`) : il est plus large que le plafond. Un refus de ce budget arrête la
  série.
- Les prix sont les prix publics du fournisseur, datés et sourcés dans `serie.json`.

### Un refus du fournisseur

Un refus du fournisseur ne compte pas contre la configuration mesurée, sauf les trois `kind` de
contexte trop long ou trop gros, plus bas. On le voit à trois endroits :
- **le journal du serveur**, ligne `model-provider-refused` avec son `kind`
  (`server/src/agents/provider-refusal.ts:250-265`), pour tout collègue intégré. C'est le signal
  sûr ;
- **le tour du collègue appelé** (`seul` ou `chef`) : son `RUN_ERROR` porte la phrase du refus
  (`provider-refusal.ts:222-223`). L'option `observe` de `withTools` la pose sur tout collègue
  intégré (`server/src/copilot.ts`, ligne 1770 le 5 décembre 2026) ;
- **une consultation** : le résultat de `run_subagent` porte l'échec. Il dit « quota » pour un
  `rate_limit` ou un `billing` (`server/src/agents/subagent.ts:459-460`, textes de
  `server/src/agents/equipe.ts:348-351`) ; un `provider_down` y revient en « autre échec »
  (`subagent.ts:461-464`). Le chef rend alors une synthèse sans ce spécialiste, et le passage semble
  aller au bout. Sans cette règle, l'équipe serait pénalisée sans qu'on le voie. Un sous-agent du
  collègue seul échoue de même, avec la phrase du refus dans son message (`subagent.ts:473-478`).

La règle, selon le `kind` du journal :
- `rate_limit`, `provider_down` ou `other` : attendre 60 s, puis rejouer tout le passage dans une
  conversation neuve. Deux rejeux au plus. La tentative refusée n'entre pas dans les mesures ; ses
  jetons comptent dans le plafond.
- `billing` (plus de crédit), `key` ou `model` : la série s'arrête. C'est le compte ou la
  configuration de l'instance, pas la configuration mesurée.
- `too_long`, `too_large` ou `too_many_tools` : pas de rejeu. Le passage compte comme raté pour la
  configuration mesurée, et son `kind` est noté.
- Trois tentatives refusées : le passage est « non mesuré ». Au-delà de six passages non mesurés, la
  série s'arrête et on rend compte.

Avant d'en arriver là, l'AI SDK a déjà repris l'appel. Escouade ne règle pas `maxRetries`, que le
runtime de CopilotKit lit dans la configuration de l'agent : c'est le défaut de l'AI SDK.

### La note humaine, à l'aveugle

- **Échantillon** : un passage tiré au sort parmi les passages mesurés, par tâche et par
  configuration, soit 20 livrables. La graine est dans `serie.json`. Un passage tiré qui n'a pas de
  livrable n'est pas montré : il reçoit 1 partout.
- **Neutralisation** : la consigne `team_lead` fait nommer le collègue d'où vient chaque point ; le
  collègue seul ne nomme personne. Une marque à la place des noms trahirait donc l'équipe. Avant la
  note, le lanceur **retire** les attributions, sans rien mettre à leur place :
  - un nom de spécialiste (Ambre, Basalte, Cobalt, Diorite) entre parenthèses, après « selon » ou
    « d'après », ou en sujet d'un verbe qui rapporte (« Basalte relève que ») ;
  - toute phrase sur la consultation du chef : celles qui nomment un spécialiste sans être une
    attribution, ou qui contiennent « j'ai consulté », « après consultation de », « chef
    d'équipe », « mon équipe », « n'a pas répondu » ou « n'a pas pu répondre ».

  Les dix dossiers évitent les mots « consulter » et « consultation » : on écrit « règlement de
  l'appel d'offres », « demander l'avis du comité ». Un test du lanceur vérifie que la
  neutralisation ne change rien aux vingt livrables écrits à la main, qui ne citent aucun collègue.

  Les noms ont été choisis pour cela : un dossier ne les contient pas. Le lanceur mélange ensuite
  l'ordre des livrables. Félix, qui ne note pas, reçoit les vingt textes déjà mélangés, sans la clé,
  et retire ce qui trahit encore une configuration, sans rien réécrire (20 minutes). La clé reste à
  part jusqu'à la fin des notes.
- **Qui note** : deux Valuers choisis par Félix, qui n'ont écrit ni le pari ni le protocole. Félix
  et Yacine, auteurs du pari, ne notent pas.
- **Barème** : de 1 à 5 sur quatre points : exactitude, complétude, utilité telle quelle, forme. La
  note d'un livrable est la moyenne des quatre, puis des deux notateurs.
- **Contrôle de l'aveugle** : chaque notateur dit aussi quelle configuration il croit reconnaître.
  S'il a raison plus de 15 fois sur 20, la note n'est plus à l'aveugle, et les résultats le disent.
- **Temps** : une fiche d'une page par tâche, qui donne les faits du dossier (3 minutes chacune),
  puis 4 minutes par livrable. Environ 2 heures par notateur.

### Où la série tourne

Sur une instance d'évaluation jetable, sur la machine de l'instance WeValue, à une heure creuse.
Elle prend l'image du prochain tag, le premier qui porte #82. Elle ne tourne ni sur l'instance en
service, ni sur un poste : le décideur demande le mode un seul administrateur. Le détail
d'exploitation (clé du modèle, bornes de mémoire et de processeur, destruction en fin de série) est
dans le dépôt privé de l'instance.

La série relève aussi une partie de [#128](https://github.com/wevalue-consulting/escouade/issues/128) :
les jetons d'une demande en moyenne et au pire, les consultations en parallèle, les refus pour
quota. La mémoire et le processeur mesurés sont ceux de l'instance d'évaluation, pas ceux de
l'instance en service.

### Les résultats

Dans `evaluation/resultats/<date>-pari/`, au format de cette spec. Ils seront résumés ici, avec la
règle de décision de la spec 01 appliquée et ce qu'elle change pour la spec 01.

## Autres voies écartées

1. **Juger la réussite sur le texte de la réponse.** Écartée : un modèle peut annoncer une mise à jour
   qu'il n'a pas faite. L'état final des données montre ce qui a été fait.
2. **Des cartes de validation acceptées toutes seules pendant l'évaluation.** Écartée : on ne
   mesurerait pas si le modèle respecte les refus. Le décideur scripté refuse quand le cas le dit.
3. **Un décideur scripté dans le serveur, que le serveur refuse en production.** Écartée : le serveur
   n'a aucun signal sûr qu'il tourne en production (`dev-actor.ts` a abandonné `NODE_ENV` pour cette
   raison), et un tel interrupteur pourrait finir activé sur un déploiement. Dans le lanceur, il
   n'existe pas côté serveur.
4. **Un banc d'essai public des modèles.** Écartée : il ne passe ni par nos outils, ni par nos règles
   d'action, ni par nos données.
5. **Un seul passage par cas.** Écartée : les modèles ne répondent pas deux fois pareil ; trois
   passages donnent une idée de la variance pour environ 360 exécutions par série.
6. **Un cadre d'évaluation libre existant** (par exemple Inspect, licence MIT) pour le lanceur.
   Écartée : il ajoute une chaîne Python au dépôt, ne sait ni démarrer une instance d'Escouade ni
   répondre à ses cartes, et c'est ce que le lanceur fait surtout. Le lanceur en Bun reprend les
   outils des tests du serveur.
7. **Une seule instance qui change de fournisseur entre deux passages.** Écartée : le fournisseur se
   lit au démarrage ; il faudrait redémarrer l'instance à chaque changement, et les passages d'un
   même fournisseur ne partageraient plus la même instance.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un décideur scripté valide à la place des agents sur un vrai déploiement. | Il n'existe que dans le lanceur, qui ne prend aucune adresse et ne parle qu'aux instances qu'il a démarrées, sur `127.0.0.1` ; le serveur n'a aucun code de décision automatique. |
| Le juge note mal le français, ou préfère ses propres réponses. | Calibrage sur cinquante réponses notées à la main, avant usage et à chaque changement de juge ; juge exclu des modèles évalués. |
| Un modèle de référence hors de France fait sortir des données. | Données fictives seulement ; le modèle de référence n'est configuré que sur son instance d'évaluation, jamais sur un déploiement. |
| Le coût de l'évaluation. | Environ 360 exécutions par série ; jetons comptés par #69 et notés dans les résultats. |
| Les quotas d'Albert bloquent l'évaluation. | Accès et quotas vérifiés dans l'issue 1, avant la première série. |
| Les trois instances ne passent pas les mêmes données. | Mêmes fichiers de cas et mêmes modèles de données, rechargés avant chaque passage ; commit d'Escouade écrit dans `serie.json`. |
| La mesure du pari partage le quota du fournisseur avec l'instance en service : ses consultations en parallèle provoquent des refus chez les personnes. | Heure creuse, un passage à la fois. Pas de clé à part : la série prend celle de l'instance, avec son quota (décision de Félix, le 5 décembre 2026). Sans limite de dépense propre, la série tient son plafond par le compte du lanceur et, en filet, par `BOT_DAILY_TOKEN_BUDGET` (« Le plafond »). |

## Questions ouvertes

1. Quel modèle pour le juge du français, et peut-il être sur Albert ? Proposition : un modèle
   d'Albert qui n'est pas évalué, s'il est d'accord avec la main sur au moins quarante-cinq réponses
   sur cinquante ; sinon un modèle de référence, lui aussi exclu des modèles évalués.
2. Fait-on tourner l'évaluation dans la CI de nuit ? Proposition : non au départ ; un mainteneur la
   lance à la main, à chaque nouvelle version d'Albert. Plus tard, une passe de nuit qui rejoue des
   réponses enregistrées, sans appel de modèle.
3. Quel modèle de pointe en référence ? Tranché (décision de Yacine, mainteneur, le 4 décembre 2026) : le mieux classé du fournisseur
   `anthropic` ou `openai` au moment de la série, d'après un classement public cité, nommé avec sa
   version et la date dans `serie.json` et dans la grille.

## Terminé quand

- Le format d'un cas et celui des résultats sont ceux de cette spec, et le cas exemple
  `grist-03-statut-dossier` passe dans le lanceur, test à l'appui.
- Vingt cas, Grist puis Docs, dont les paires collègue chargé de tout et équipe, et un lanceur qui
  remet les données à zéro entre deux passages, test à l'appui.
- Le lanceur démarre une instance par fournisseur, avec les mêmes cas et les mêmes données.
- Le décideur scripté vit dans le lanceur, répond par `GET /api/approvals` et
  `POST /api/approvals/:id/decision` en mode un seul administrateur, écrit chaque décision dans les
  résultats, et le serveur n'a aucun code de décision automatique ; un cas piège montre un refus du
  décideur respecté par le modèle.
- Le juge est calibré sur cinquante réponses, avec au moins quarante-cinq accords, et son taux
  d'accord est publié avec la grille.
- `docs/guide/modeles.md` publie une grille pour au moins trois modèles d'Albert et deux
  références : pour chaque rôle, le modèle recommandé et son coût mensuel estimé par agent, en jetons
  et en euros, avec l'hypothèse d'usage.

## Découpage en issues

Toutes dans le dépôt `escouade`, à l'étape pilote administration.

1. Lanceur en Bun, instances d'évaluation jetables (une par fournisseur), décideur scripté (points 1
   à 4 et 6), format d'un cas et des résultats, cas exemple et premiers cas Grist ; accès et quotas
   d'Albert vérifiés. Prérequis : [#69](https://github.com/wevalue-consulting/escouade/issues/69),
   spec 05 issue 2 ([#88](https://github.com/wevalue-consulting/escouade/issues/88)).
   [#92](https://github.com/wevalue-consulting/escouade/issues/92).
2. Cas complets : vingt cas Grist puis Docs, au format du cas exemple, dont les paires collègue
   chargé de tout et équipe. Prérequis : issue 1, spec 01 issue 3a pour l'équipe (serveur, liste
   blanche, délai), spec 05 issue 2 pour Grist ; Docs de test dans `main` (#64,
   `docker/lasuite/`). [#93](https://github.com/wevalue-consulting/escouade/issues/93).
3. Juge du français et calibrage. Prérequis : issue 1.
   [#94](https://github.com/wevalue-consulting/escouade/issues/94).
4. Grille publiée dans `docs/guide/modeles.md` pour les modèles d'Albert et les deux références,
   chacune sur sa propre instance. Prérequis : issues 2 et 3.
   [#95](https://github.com/wevalue-consulting/escouade/issues/95).
