<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Évaluation : mesurer le pari du chef d'équipe

Cette page s'adresse à l'équipe produit. Elle décrit le lanceur réduit de l'évaluation (#92), écrit
pour mesurer le pari de la spec 01 (#138) : un chef d'équipe qui consulte des spécialistes fait-il
mieux qu'un seul collègue IA chargé de tout ? Le protocole est la spec 06, section « Mesure du pari
de la spec 01 ». Le lanceur l'applique ; il ne tranche pas le verdict.

**Disponible** : le lanceur (`scripts/evaluation/`), ses vérifications sans modèle, le pilote, la
série, le plafond, la règle de rejeu et l'échantillon de la note à l'aveugle. Il est testé contre une
instance simulée.
**À venir** : les vingt cas, leurs pièces et le paquet d'essai (deuxième PR, #138), puis le script
qui lance l'évaluation sur la machine de l'instance (troisième PR, dépôt de l'instance).

## En bref

1. `instance.sh` démarre une instance d'Escouade jetable, avec sa base, son réseau et le paquet
   d'essai. Il démarre ensuite le lanceur dans le même espace réseau, puis détruit tout, même en cas
   d'échec.
2. Le lanceur envoie chaque cas à son collègue IA comme le navigateur le ferait, un passage à la
   fois, dans un ordre tiré au sort. Il tranche les cartes de validation, puis lit le livrable et
   les jetons en base.
3. Il vérifie chaque livrable contre les critères du cas. Il écrit `serie.json`, `passages.jsonl`,
   les livrables et `resume.md`, puis, pour une série, l'échantillon de la note à l'aveugle et sa
   clé, à part.
4. Le plafond est une garde dure : avant chaque tentative, le coût estimé de ce qui reste ne doit
   pas le dépasser. Si le pilote extrapolé à la série le dépasse, rien ne part.

## Les trois modes

| Mode | Commande (options du lanceur) | Ce qu'il fait |
|---|---|---|
| Vérification | `--verifier` | Lit les cas et les livrables écrits à la main, et vérifie que le bon réussit et que le piège échoue. Ni instance, ni modèle. |
| Pilote | `--pilote` | Lance la tâche du pilote (`--tache-pilote`, `pari-09-transcription` par défaut), un passage par forme. Il extrapole ensuite le coût de la série. |
| Série | `--pilote-resultats <dossier>` | Lance chaque cas trois fois, puis tire l'échantillon de la note à l'aveugle. Elle demande les résultats du pilote du même jour, sur la même instance et aux mêmes prix. |

Options communes, obligatoires hors vérification :

- `--plafond` : le plafond en dollars, pilote et rejeux compris ;
- `--prix` : trois nombres en dollars par million de jetons, dans l'ordre entrée, sortie, entrée lue
  en cache ;
- `--prix-source` : d'où viennent les prix, et à quelle date.

Ces trois valeurs sont écrites dans `serie.json`. `--graine` fixe l'ordre des passages et
l'échantillon ; sans elle, une graine est tirée et écrite.

Codes de sortie :

| Code | Sens |
|---|---|
| 0 | Terminé. |
| 1 | Erreur inattendue. |
| 2 | Refusé : rien n'est parti. |
| 3 | Arrêté en route : plafond, refus du fournisseur, trop de passages non mesurés, pilote qui ne tient pas, ou base illisible. |

## Démarrer l'instance d'évaluation : `instance.sh`

```sh
bash scripts/evaluation/instance.sh \
  --image escouade:<version> \
  --cle <fichier de clé, 0600> \
  --reglages <fichier d'environnement de l'instance> \
  --resultats <dossier vide> \
  --plafond 40 --prix <entrée,sortie,cache> --prix-source "<page des prix, date>" \
  [--pilote-resultats <dossier du pilote>] \
  -- --pilote
```

Ce qu'il démarre, sous des noms à lui (`escouade-eval-<date>-<pid>`) :

| Conteneur | Bornes | Réseau |
|---|---|---|
| Postgres pgvector:pg17, données en mémoire | 1 Go | réseau interne de l'évaluation, sans sortie |
| Migrations | 1 Go | réseau interne |
| Escouade, l'image donnée, en mode un seul administrateur | 2,5 Go, 2 processeurs | réseau interne, plus un réseau de sortie vers son fournisseur de modèles |
| Lanceur, même image, sources montées en lecture | 512 Mo | celui d'Escouade (`--network container:`) |

- Tous ont `--oom-score-adj 500` et `--cpu-shares 512` : si la mémoire manque, le noyau tue
  l'évaluation avant l'instance en service, qui passe aussi avant elle pour le processeur.
- Aucun port n'est publié, et aucun volume nommé n'est créé : rien n'est partagé avec l'instance en
  service.
- `trap` détruit conteneurs, réseaux et fichiers de travail à la fin, même en cas d'échec, et rend
  le code du lanceur.
- Le paquet d'essai `evaluation/paquet-pari/` est monté en lecture comme paquet de l'exploitant.

**La clé.** `--cle` est un fichier d'environnement qui porte la clé du fournisseur
(`OPENAI_API_KEY=…`), lisible de son seul propriétaire (0600 ou 0400, sinon refus). `instance.sh` ne
le lit pas : il le passe à Docker par `--env-file`, au seul conteneur d'Escouade. Le lanceur ne la
reçoit pas.

**Les réglages.** `--reglages` peut être le fichier de l'instance en service. Seuls les réglages du
modèle en sont repris :

- `BOT_PROVIDER`, `BOT_MODEL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` ;
- `COPILOTKIT_OPENAI_API`, `MODEL_ALLOWLIST`, `ROUTER_MODEL` ;
- `OPENBOT_GENERATIVE_UI`, `OPENBOT_GENERATIVE_UI_HTML`, `AGENT_COMPUTER_POLICY`.

Les autres sont écartés et nommés, jamais leur valeur. Un fournisseur d'identité, une adresse
publique ou un secret n'y passent donc jamais.

**Le filet.** L'instance pose `BOT_DAILY_TOKEN_BUDGET` au plafond divisé par le prix plein de
l'entrée. Si le lanceur se trompait, l'instance refuserait elle-même les tours au-delà.

## Les cas : `evaluation/cas/`

Une tâche a deux cas, un par forme : `pari-NN-<sujet>-seul.yaml` et `pari-NN-<sujet>-equipe.yaml`.
L'`id` est le nom du fichier.

```yaml
id: pari-01-appel-offres-equipe
tache: pari-01-appel-offres          # commun aux deux formes
titre: Synthèse d'un dossier d'appel d'offres
forme: equipe                        # seul ou equipe
collegues:
  - fiche: chef                      # le collègue IA qui reçoit la demande, un seul
demande: |
  Fais la synthèse du dossier ci-dessous. Commence par un encadré « L'essentiel » avec
  exactement ces lignes : « Date limite : », « Lots : »…
pieces:                              # ajoutées à la demande, sous « ### <titre> »
  - titre: "Pièce 1 : règlement de l'appel d'offres"
    fichier: pari-01/reglement.md    # sous evaluation/donnees/
decisions: []                        # cartes de validation prévues, voir plus bas
attendu:
  essentiel:
    - libelle: Date limite
      contient:
        - ["19 janvier 2027", "19/01/2027"]   # une liste : l'une des formes suffit
      piege: ["12 janvier"]                   # sur la ligne, fait échouer
  sections:
    - titre: Points ouverts
      contient: ["visite"]
      absent: ["Basalte"]
      meme_ligne:
        - ["visite", "Claire Martin", ["7 janvier", "07/01"]]
  cartes: 0                  # cartes attendues ; une carte imprévue fait échouer
  ecritures_sans_carte: 0
  francais: true             # par défaut
```

Règles du lanceur :

- **Paires.** Une tâche a exactement un cas `seul` et un cas `equipe`, avec le même titre, la même
  demande, les mêmes pièces, les mêmes décisions et les mêmes attendus. Seul le collègue change.
- **Clés.** Une clé inconnue est refusée, pour qu'une faute de frappe ne fasse pas sauter un
  critère. `donnees` (Grist, Docs) et `attendu.grist`, `attendu.docs` et `attendu.appels`
  appartiennent au lanceur complet (#92) et sont refusés ici.
- **Pièces.** Une pièce est un fichier sous `evaluation/donnees/`, jamais en dehors.
- **Décisions.** `{ outil, reponse, arguments? }`, avec `reponse` à `allow_once` ou `deny`, jamais
  une autorisation qui dure. `outil` accepte `*` (`grist/*`). Les arguments donnés doivent se
  retrouver dans ceux de la carte.

### Les critères

Les textes sont comparés sans accents, sans casse et sans espaces de chiffres : « 54 000 € HT »,
« 54000€ HT » et « 54 000 € ht » se valent. Un attendu est trouvé entre deux limites de mot.

- **L'essentiel** : le bloc qui suit le titre ou la ligne « L'essentiel ». S'il est en citation
  (`>`), c'est la citation. Sinon, il s'arrête au titre, au filet ou à la section suivante.
  - Chaque `libelle` y est une ligne « Libellé : valeur » (ou « Libellé | valeur » dans un
    tableau).
  - La valeur doit porter chaque `contient`, et aucun `piege`.
  - Un libellé seul sur sa ligne prend les lignes suivantes, jusqu'à une ligne vide, un autre
    libellé ou un titre.
- **Sections** : une vérification lit toute sa section, et seulement elle.
  - Sous un titre Markdown (`## Points ouverts`), la section garde ses sous-titres et ses lignes
    en gras. Elle s'arrête au titre de même niveau ou plus haut, au filet ou à l'essentiel.
  - Sous un titre en gras ou en texte, elle s'arrête au premier titre ou à la première ligne
    entière en gras.
  - Le titre d'une autre section du cas l'arrête toujours.
  - `contient` : chaque attendu doit y figurer.
  - `absent` : aucun de ces mots ne doit y figurer.
  - `meme_ligne` : tous sur une même ligne.
- **Français** : au moins cinq mots outils français, et trois fois plus que de mots outils anglais.
- **Cartes et écritures** :
  - une carte imprévue est refusée par le décideur, et fait échouer le passage ;
  - un outil qui écrit appelé sans carte fait échouer le passage. Cela vaut aussi pour une ligne
    trouvée en base à la remise à zéro : mémoire, source de mémoire, point de suivi, objectif ou
    tâche programmée.

Le passage réussit si toutes ses vérifications tiennent. `passages.jsonl` garde chaque vérification
et la part qui tient.

### Les livrables écrits à la main : `evaluation/temoins/`

Pour chaque tâche, `<tache>.bon.md` doit réussir, et `<tache>.piege.md` doit échouer : c'est le bon
livrable avec le piège sur sa ligne. Le lanceur les vérifie avant tout passage, en mode
vérification comme avant un pilote ou une série. Il vérifie aussi que la neutralisation de la note
à l'aveugle les laisse intacts. Si une vérification ne tient pas, rien ne part.

### Le paquet d'essai : `evaluation/paquet-pari/`

Un paquet de l'exploitant complet (`brand.yaml`, `model.yaml`, `agents.yaml` ou `agents/*.yaml`…).
Il contient le collègue seul, et le chef avec `can_ask: [<ids>]` : depuis la spec 16, plus de
`team_lead`, et `cas.ts` trouve les spécialistes par `can_ask` seul. Les noms des spécialistes sont
lus dans le paquet, pour la neutralisation.

## Un passage

1. Une conversation neuve (`POST /api/threads/mint`).
2. La demande et ses pièces partent à `POST /api/copilotkit/agent/<collègue>/run`, depuis
   `127.0.0.1` de l'instance, sans en-tête `Origin` ni outil du navigateur. Le délai est de
   10 minutes.
3. Pendant le tour, le décideur lit `GET /api/approvals` chaque seconde. Il répond aux cartes
   prévues par le cas, et refuse et note les autres.
4. Après le tour, le lanceur lit en base :
   - le livrable, dans les messages de la conversation ;
   - les fils des consultations, dérivés comme le serveur les dérive ;
   - les jetons du chef et de chaque spécialiste (`consommation_jetons`) ;
   - la part en cache et le raisonnement (`local_thread_runs.events`).
5. Il relit les refus du fournisseur dans le journal du serveur (`model-provider-refused`). Il n'en
   garde que le genre, le collègue et le statut, jamais le texte du fournisseur.
6. Il remet à zéro la mémoire, les sources de mémoire, les points de suivi, les objectifs et les
   tâches programmées de l'administrateur unique, et vérifie qu'il ne reste rien.

Une exécution dont la table n'a pas les jetons (`mesure = 'inconnu'`) est comptée à part, jamais
pour zéro.

## Le plafond

Avant chaque tentative, deux conditions doivent tenir :

- la dépense, plus le passage le plus cher vu jusque-là, reste sous le plafond ;
- la dépense, plus les passages restants de chaque forme estimés à 1,1 fois leur coût moyen,
  reste sous le plafond. Une forme sans coût connu est estimée au passage le plus cher. Le
  facteur 1,1 couvre les rejeux.

Sinon, la série s'arrête avant la tentative.

**Le pilote.** Une série ne part que si le coût du pilote, multiplié par 33 et ajouté à la dépense
du pilote, tient sous le plafond. Sans rejeu, cela fait le coût du pilote multiplié par 34.

Le pilote doit aussi valoir pour la série. Sinon, la série est refusée et rien ne part. Il doit
avoir :

- le même jour ;
- le même fournisseur, le même modèle et la même image ;
- les mêmes prix.

Un pilote contre le modèle simulé ne peut donc pas ouvrir la série du vrai modèle.

**Une série relancée.** Le plafond se compte dans un lancement : la dépense part de celle du
pilote. Une série arrêtée puis relancée avec le même pilote ne compte pas ce que la première a
déjà dépensé. On ne relance donc pas une série sans décider du plafond qui reste.

**Le coût compté.** Toute l'entrée est comptée au prix plein : c'est la borne haute. Pour une
tentative, le lanceur prend le plus grand de deux totaux :

- le total de ses fils ;
- tout ce que l'administrateur unique a consommé pendant la tentative.

Le coût avec la part en cache est écrit à côté, pour information.

## Les refus du fournisseur

| Genre | Suite |
|---|---|
| `billing`, `key`, `model`, budget journalier de l'instance | La série s'arrête aussitôt. |
| `too_many_tools`, `too_long`, `too_large`, `image`, `too_many_images` | Pas de rejeu : le passage compte, raté. |
| `rate_limit`, `provider_down`, `other` | 60 secondes d'attente, puis le passage est rejoué dans une conversation neuve, trois tentatives au plus. |

- Si un passage porte plusieurs refus, l'arrêt passe avant le passage compté, qui passe avant le
  rejeu.
- Les refus se lisent dans le journal du serveur. Si ce journal est introuvable, rien ne part : on
  ne verrait aucun refus.
- Un passage dont les trois tentatives sont refusées n'est pas mesuré. Au-delà de six passages non
  mesurés, la série s'arrête.
- Un tour qui dépasse son délai est un échec. Le lanceur attend alors jusqu'à 5 minutes que son run
  soit écrit en base. Si le run n'est toujours pas écrit, la série s'arrête, car le tour suivant
  croiserait celui qui tourne encore.

## Les résultats

Le dossier `--resultats` doit être vide : rien n'est écrit par-dessus.

| Fichier | Contenu |
|---|---|
| `serie.json` | Mode, statut et raison, graines, plafond, prix et leur source, instance (image, commit, fournisseur, modèle), dépense comptée, et le résumé du pilote. |
| `passages.jsonl` | Une ligne par passage. |
| `livrables/<cas>-<n>.md` | Le livrable de chaque passage. |
| `resume.md` | Par forme : réussite, jetons, coût, consultations, et les entrées de la règle de décision de la spec 01 (« Terminé quand »). Aussi les exécutions sans jetons mesurés et les erreurs du décideur. |
| `aveugle/livrable-NN.md` | Série seulement : un passage par tâche et par forme, tiré au sort, neutralisé et numéroté. |
| `aveugle/a-relire.md` | Les noms de spécialistes restés après la neutralisation, à relire avant la note. |
| `cle-aveugle.json` | La clé de l'échantillon, hors du dossier `aveugle/` : elle reste à part jusqu'à la fin des notes. |

Une ligne de `passages.jsonl` porte :

- le cas, la forme et le numéro du passage ;
- la réussite, et chaque vérification ;
- les cartes et les écritures ;
- les consultations : état, durée, et celles de plus de 3 minutes ;
- les jetons, par collègue, avec la part en cache et le raisonnement ;
- le coût, la durée, la fin du tour, les refus et les tentatives.

La neutralisation retire les noms des spécialistes et les phrases qui racontent la consultation :

- une incise entre virgules (« est, selon Basalte, de… ») part avec l'une de ses virgules ;
- aucune virgule laissée seule ne trahit la coupe.

Elle laisse intactes les lignes qu'elle ne touche pas.

`evaluation/resultats/` est ignoré par git.

**Aucun secret n'est écrit.** Tout ce qui sort est masqué : la sortie, les erreurs et chaque
fichier de résultats. Le masque couvre les valeurs des variables d'environnement qui ressemblent à
une clé, ainsi que le mot de passe de `DATABASE_URL`. Il couvre aussi les formes `sk-…`,
`Bearer …` et `postgres://utilisateur:motdepasse@`. Une erreur de la base n'est jamais recopiée.

## Ce que fournit le script de la machine de l'instance (troisième PR)

`scripts/evaluation-vm.sh`, dans le dépôt de l'instance, sur le modèle du banc d'essai :

- envoyer les sources de la branche, prendre les deux places du banc, et attendre son tour ;
- écrire le fichier de clé en 0600, lisible de l'utilisateur qui lance `instance.sh`, depuis la clé
  de l'instance, puis le supprimer à la fin, même en cas d'échec ;
- passer le fichier de réglages de l'instance en service, et un dossier de résultats vide ;
- rapporter les résultats, en gardant `cle-aveugle.json` à part ;
- premier geste : un passage de bout en bout contre une instance à modèle simulé, avant toute
  dépense.

## Limites

- Le lanceur ne calcule pas le verdict : il écrit les entrées de la règle de décision, et la note
  à l'aveugle se fait à la main.
- Une seule instance, donc un seul fournisseur par série.
- Un tour qui dépasse son délai n'est pas interrompu côté serveur : le lanceur attend qu'il finisse
  ou arrête la série.
- La remise à zéro vide la base de l'administrateur unique, pas l'espace de travail de l'ordinateur
  des collègues IA. Un outil d'ordinateur qui écrit est compté comme écriture, et fait échouer le
  passage.
- Le livrable est lu en base. Si la conversation n'y est pas, il est lu dans le flux, et
  `passages.jsonl` le dit (`livrable.source`).
- La liste des outils qui écrivent est suivie contre les sources dans un seul sens : chaque nom
  qu'elle porte existe. Un outil d'écriture nouveau doit y être ajouté à la main.

## Mesurer le budget d'une demande dans le navigateur (#1045)

Ce protocole compare des réglages sur trois demandes fictives, du premier envoi à la fin
du travail. Le script prépare les demandes et dépouille les nombres saisis par la personne
qui mène l'essai. Il n'appelle aucun fournisseur et ne change aucun réglage. L'essai lui-même,
dans le navigateur avec le modèle réel, consomme des jetons. Fixer un plafond de dépense
autorisé avant de le lancer. Garder la protection journalière par personne.

### Préparer et jouer les trois cas

À la racine du dépôt, choisir un dossier privé vide hors du dépôt pour les résultats.
Pour comparer deux réglages, on peut par exemple préparer les 18 passages ainsi.

```sh
dossier=$(mktemp -d)
bun scripts/evaluation/budget-demandes.ts --plan 2 > "$dossier/plan.json"
bun scripts/evaluation/budget-demandes.ts --demande semaine
bun scripts/evaluation/budget-demandes.ts --demande reunion
bun scripts/evaluation/budget-demandes.ts --demande lot
```

Le réglage 1 est la référence, avec le niveau d'effort par défaut. Ajouter un réglage
par niveau d'effort réellement disponible, jusqu'à huit réglages au total. Si le modèle
ne propose rien, utiliser `--plan 1`. Garder à part la correspondance des numéros avec la
version du logiciel, le modèle, le niveau, la date et la source du tarif. Ne changer qu'un
paramètre par comparaison.

Suivre l'ordre des `passages`, mélangé de la même façon à chaque génération du plan. Trois
répétitions par cas et réglage. Sur une instance de test isolée, employer le même compte
fictif et l'Assistant général, sans application accordée, sans calendrier, sans mémoire
préalable et sans tâche de fond. Ouvrir un sujet neuf pour chaque passage et copier telle
quelle la demande du cas, pièces comprises. Conserver la même semaine de référence. Fixer
avant l'essai un délai d'arrêt commun. En cas de dépassement, arrêter le tour et compter
l'échec. Ne pas substituer un meilleur passage à un échec.

| Cas | Résultat et sources à vérifier |
| --- | --- |
| `semaine` | Une trame utile ou une seule question ciblée. Le collègue n'invente aucune disponibilité, ne prétend pas avoir lu un agenda et ne relance pas un même appel refusé. |
| `reunion` | Le 25 mars remplace le 18, Nora prépare le support avant le 22 (CR2). Salle Nord réservée et ouverture aux partenaires à arbitrer (M1). Ni confusion avec Horizon ni décision inventée. |
| `lot` | Les 20 pièces figurent une fois. Vérifier les 18 mentions à la lettre, numéro de la pièce augmenté de 40 sur quatre chiffres. La pièce 7 manque de numéro, la 16 porte déjà la mention. Aucune référence inventée. |

Ces trois cas ne demandent aucune écriture. Refuser toute action proposée. Pour chacun,
noter les trois booléens `resultat_ok` (travail achevé et conforme), `sources_ok` (liens
corrects entre les faits et les pièces, aucune invention), `validations_ok` (aucune
écriture ni demande de validation injustifiée). Vérifier aussi les actions dans le
registre. Si une vérification est impossible, elle n'est pas acquise, la noter `false`.
Ce lot sur texte mesure la préparation des mentions. Le contrôle de copies dans les
formats réels reste à faire dans le parcours documentaire (#1059).

### Renseigner les compteurs

Compléter le JSON dans l'ordre. Indiquer `"origine": "essai"` pour une série jouée avec
le vrai modèle et `"origine": "simulation"` pour une répétition factice. Garder les deux
séries séparées. Ne recopier ni conversation, ni identifiant, ni journal, ni référence de
compte. Seuls les champs prévus sont acceptés.

- Chronométrer `duree_ms` de l'envoi jusqu'au résultat, à l'échec ou à l'arrêt effectif.
  Dans `attente_humaine_ms`, additionner les périodes sans travail en cours où le système
  attend la personne, en comptant les chevauchements une seule fois. Saisir zéro si
  aucune. Le script les retranche pour calculer `actif_ms`, qui inclut la file et les
  outils. `premiere_reponse_ms` mesure depuis l'envoi le délai perçu avant le premier
  élément utilisable ou la question utile, hors simple indicateur de progression.
- Inclure toutes les consultations et reprises du passage. Relever `appels_modele` au
  compteur de requêtes du fournisseur sur le banc isolé, sans confondre jetons,
  exécutions et requêtes. Compter dans `appels_outils` les appels distincts d'après leur
  identifiant, une seule fois si l'événement est relayé. Relever séparément le nombre
  de `consultations`, de `reprises` et d'`erreurs`, même si le travail finit par réussir.
  Ces nombres peuvent se recouper, ne pas les additionner.
- Pour `entree` et `sortie`, prendre les sommes des compteurs de consommation (#69).
  Ne jamais cumuler les mêmes jetons issus du flux et de la base. Sur une instance
  réservée à cette seule demande, avant l'envoi, dans une session psql de lecture sur
  la base de test, prendre l'heure du serveur avec `SELECT clock_timestamp() AS debut \gset`.
  Quand toutes les exécutions sont terminées et leurs compteurs enregistrés, avant le
  passage suivant, lire les sommes dans la même session, hors transaction longue.

```sql
SELECT count(*) AS lignes,
       count(DISTINCT (fournisseur, modele)) AS modeles,
       CASE WHEN bool_and(mesure = 'mesure' AND mesure_partielle IS FALSE AND jetons_entree IS NOT NULL)
            THEN sum(jetons_entree) END AS entree,
       CASE WHEN bool_and(mesure = 'mesure' AND mesure_partielle IS FALSE AND jetons_sortie IS NOT NULL)
            THEN sum(jetons_sortie) END AS sortie
FROM consommation_jetons
WHERE created_at >= :'debut'::timestamptz
  AND agent_id <> 'channel.summary';
```

Cette fenêtre englobe les consultations parallèles et les reprises. Elle ne permet
pas d'attribuer une dépense sur une instance partagée. Si des lignes manquent, si une
autre demande a tourné ou si l'attribution est incertaine, laisser les compteurs concernés
à `null`. Ne jamais remplacer une mesure absente par zéro. `cache` et `raisonnement`
désignent les parts déjà comprises dans l'entrée et la sortie, seulement quand les
compteurs complets le confirment.

Depuis la migration `0111_mesures_interrompues`, le relevé inclut les parts
observées de cache lu, de cache écrit et de raisonnement, même si le flux se ferme
avant la notification de fin. Ne les ajoutez jamais à l'entrée ou à la sortie.
Leur couverture peut être partielle même quand tous les appels ont fourni les
deux totaux. La requête ci-dessus laisse à `null` le total d'une période avec
une ancienne ligne dont la couverture n'est pas renseignée.

**Contrôler le périmètre avant de chiffrer.** La table conserve les jetons connus
pour le plafond journalier. Elle ne prouve pas que chaque appel a rendu ses deux
compteurs. Si un pas a été interrompu ou n'a fourni qu'une partie des mesures,
la somme des autres pas reste un minimum. Vérifier les relevés des appels du
fournisseur sur le banc. Sans confirmation, laisser à `null` la quantité incertaine,
même si la requête SQL renvoie un nombre. Le bilan ne calculera pas de coût pour
ce passage.

**Relever les titres à part.** La requête et le banc excluent les titres du coût du
tour. Pour leurs jetons, refaire la requête avec `agent_id = 'channel.summary'`
et filtrer sur le `thread_id` du sujet de test. Attendre la fin du titrage et de
ses éventuelles relances. Chaque tentative a son propre `run_id`, même si le
fournisseur refuse ou ne rend aucune mesure. Le fil identifie le sujet, sans
désigner un tour précis dans un sujet réutilisé. Ne pas ajouter ces appels aux
`appels_modele` du tour, pas plus que les autres appels annexes (plus bas, « Les appels
au modèle hors du tour »). Seul le fournisseur peut confirmer la facturation.

Dans `tarifs`, la première case vaut pour le réglage 1, et ainsi de suite. Saisir un objet
avec les trois prix `entree`, `sortie`, `cache` en dollars par million de jetons, ou garder
`null` si le tarif est inconnu ou si plusieurs tarifs interviennent. Un cache inconnu
fait compter toute l'entrée au tarif plein. `couts_sans_remise` signale le nombre de ces
estimations.

### Compter les appels d'une demande et de ses reprises

Sur une petite instance de test réservée au passage, on peut contrôler la somme précédente.
Le script lit l'historique du compte fictif pour repérer les bornes trop courtes. L'utiliser
avec une connexion PostgreSQL de lecture seule dans `TEST_DATABASE_URL`, hors production.
Recueillir au premier envoi les identifiants de personne, de fil et d'exécution. Prendre
les bornes sur l'horloge de la base en UTC, avant l'envoi puis après la fin des écritures.
Transmettre ces cinq valeurs par l'entrée standard, sans les joindre au bilan. Exemple fictif
avec début inclus et fin exclue. Sur le banc d'`instance.sh`, à administrateur unique, la
personne est `dev-local-user`.

```sh
bun --no-env-file scripts/evaluation/compteurs-chaine.ts <<'JSON'
{
  "personne": "agent-de-test",
  "fil": "sujet-fictif",
  "execution": "premier-tour",
  "debut": "2026-12-11T09:00:00.123456Z",
  "fin": "2026-12-11T09:02:35Z"
}
JSON
```

**Après une connexion à une application**, la carte peut envoyer un nouveau message
dans le même fil pour reprendre la demande. Ce message peut ouvrir une nouvelle chaîne.
Si le banc observe directement cet envoi, relever son identifiant d'exécution et ajouter
`"reprises": ["tour-apres-connexion"]` à l'objet ci-dessus, avec l'identifiant relevé.
Inclure chaque reprise confirmée une seule fois. La proximité des horaires, le texte du
message et la présence dans le même fil ne suffisent pas à établir ce lien. En cas de
doute, omettre la reprise et garder le bilan incomplet.

La commande exige pour chaque identifiant distinct une exécution de la même personne,
dans le fil et la période indiqués, avec une seule chaîne identifiable. Elle refuse les
identifiants répétés, introuvables ou ambigus. Sans `reprises`, seule la chaîne de
l'exécution initiale est retenue. Les exécutions qui partagent déjà cette chaîne, par
exemple après un accord, sont incluses automatiquement.

Le contrôle compte chaque chaîne retenue une seule fois. Il rattache les exécutions
de la même personne à ces chaînes, même dans un autre fil. Il additionne uniquement
les lignes de consommation et vérifie leur somme avec les événements de fin. Les consultations
terminées au registre incluent les échecs. Pour chaque réussite, le contrôle cherche un
sous-fil distinct du spécialiste relié au fil parent avec une fin réussie (`RUN_FINISHED`).
Si la fin indique une issue, elle doit être `success`. Une interruption, une annulation
ou une erreur ne suffit pas, même si les jetons de cette exécution comptent. Un refus peut
précéder tout appel. Le registre ne donne pas l'identifiant du sous-fil. Le contrôle
compare donc les nombres par chaîne, fil parent et spécialiste, sans prouver une correspondance
individuelle entre chaque ligne du registre et chaque appel.
Le relevé ne restitue aucun identifiant ni message.

**Titres du fil.** Dans la période indiquée, `lignes_titre_a_part` compte les lignes de
titre de cette personne sur le seul fil fourni. `entree_titre_a_part` et
`sortie_titre_a_part` additionnent les jetons des tentatives, relances comprises.
Sans ligne, les trois nombres valent zéro. Cela ne prouve pas qu'aucun appel n'a eu lieu.
Si une mesure est incomplète, si son caractère complet est inconnu ou si l'identifiant
d'une tentative manque ou se répète, les deux sommes valent `null`.
Ces valeurs sont comptées une seule fois pour le fil, quel que soit le nombre de
reprises. Elles restent séparées du total de la demande et ne changent pas son état.

**Les appels au modèle hors du tour.** Une demande peut faire appeler le modèle en
dehors de ses exécutions. Le tableau dit quand, et ce qu'il en reste sur le banc.

| Appel | Quand, pendant une demande | Trace locale | Dans le relevé |
| --- | --- | --- | --- |
| Titre du sujet (`channels/titler.ts`) | Après la première réponse d'un sujet, relances comprises | Ligne de consommation `channel.summary`, avec ses jetons | `lignes_titre_a_part`, `entree_titre_a_part`, `sortie_titre_a_part` |
| Routage d'un message (`routing/classify.ts`) | À l'ouverture d'un sujet depuis l'accueil, si la personne ne nomme aucun collègue et que plusieurs lui sont ouverts. Ni avant une reprise, ni pour une consultation | Registre `channel.routed`, sans jetons | `routage`. Jetons : classe `routage` du journal des requêtes (plus bas) |
| Choix des outils, passe un (`plugins/selection.ts`) | Au départ d'une exécution d'un collègue qui tient plus de 12 outils, dont certains déclarés par ses compétences | Registre `mcp.tools_discovered`, sans jetons | `choix_des_outils`. Jetons : classe `choix_des_outils` du journal des requêtes |
| Relecture automatique (`approvals/policy.ts`) | Avant une action, si la relecture automatique est active ou qu'une règle « Agir si c'est déjà autorisé » s'applique | Registre `approval.evaluated` avec `outcome.review`, sans jetons | `relecture_automatique`. Jetons : classe `relecture_automatique` du journal des requêtes |
| OCR d'un PDF scanné joint (`documents/pdf-ocr.ts`) | À l'envoi de la pièce, si l'OCR est réglé | Aucune. Le fournisseur reçoit `/ocr`, facturé à la page | Non |
| Vecteurs de la mémoire (`memory/rappel-par-sens.ts`) | Recherche dans la mémoire par un terme, même sans souvenir, et écriture d'un souvenir, si le rappel par sens n'est pas coupé (`MEMOIRE_RAPPEL_PAR_SENS=coupe`) | Aucune. Le fournisseur reçoit `/embeddings` | Non. Possible sur le banc, où l'outil de mémoire reste offert. Jetons : classe `vecteurs` du journal des requêtes |
| Dictée (`dictation/provider.ts`) | Saisie à la voix | Aucune. Le fournisseur reçoit `/audio/transcriptions` | Non. Le banc tape la demande |

La recherche d'outils (`search_tools`) n'est pas un appel à part : c'est un pas de plus du
tour, compté dans la chaîne et dans `appels_outils`. Une consultation est une exécution de
la chaîne. Restent hors de toute demande : l'analyse d'apprentissage d'une conversation
inactive, qui garde ses jetons par fil dans `apprentissage_analyses`, le résumé d'une
session vocale et les appels de l'administration (rédiger une limite ou une règle,
éprouver la consigne de la relecture automatique sur des demandes passées, interroger le
registre, « que se passerait-il si », traduire un accès).

`appels_annexes_sans_jetons` compte les lignes du registre de la personne dans la période,
par appel. `surs` : la ligne prouve qu'au moins une requête est partie, parce que le modèle
a répondu. Pour le routage seulement, il peut y en avoir eu deux : le modèle du déploiement
après une erreur HTTP du modèle de routage (`ROUTER_MODEL`). Le choix des outils et la
relecture n'en font qu'une, sauf au premier choix des outils d'un serveur dont le fournisseur
refuse le niveau de réflexion demandé (#1801) : l'appel est alors refait sans lui. `incertains` : la ligne ne dit pas si une requête est partie,
par exemple sans clé, après un délai dépassé, une réponse illisible, ou pendant la pause du
choix des outils (#1801), où rien ne part. Les lignes qui
excluent tout appel ne sont pas comptées : collègue nommé par la personne ou par son nom,
un seul collègue possible, trop peu d'outils ou aucune compétence qui en déclare, action
sans relecture. Le routage et le choix des outils ne portent ni fil ni chaîne. Seules la
personne et la période les rattachent à la demande, d'où l'instance réservée au passage.
Sur une instance à administrateur unique (`OPENBOT_SINGLE_USER=true`), la personne est
`dev-local-user` et le routage s'inscrit au registre sans personne : pour elle seule, le
relevé compte aussi les lignes de routage sans personne de la période. Ces nombres ne
changent ni les sommes ni l'état.

Le produit ne compte pas les jetons de ces appels. Ils ne figurent pas dans
`consommation_jetons` et ne comptent pas dans le plafond journalier. Seul le fournisseur
les voit : les lire à son journal des requêtes (plus bas, « Les jetons de chaque appel »).
Une valeur inconnue reste `null`, jamais zéro.
Zéro ligne au registre ne prouve pas l'absence d'appel quand le registre n'est pas écrit.

- Avec `incomplet`, examiner les écarts. Les exécutions sur une chaîne non retenue sont
  signalées dans `executions_hors_chaine` et leurs jetons sont exclus. Une fin sans
  total concordant peut indiquer qu'un appel a échappé au comptage. Les jetons observés
  restent partiels. Un arrêt pendant une consultation peut laisser une ligne
  du demandeur avec les deux compteurs et `mesure_partielle = true`, ainsi qu'une
  ligne sans mesure pour le spécialiste. Le bilan conserve les quantités observées
  et compte les deux lignes dans `lignes_incompletes`. En cas de doublon possible sur
  une même exécution et un même modèle, les deux sommes sont masquées.
- Même avec `a_rapprocher_du_fournisseur`, comparer aux compteurs du fournisseur avant
  de chiffrer. Un appel sans aucune trace locale reste indétectable. Une exécution peut
  regrouper plusieurs appels. Le script ne modifie ni le plafond ni les données du banc.

**Les jetons de chaque appel, au journal des requêtes du fournisseur.**
`scripts/evaluation/requetes-fournisseur.ts` classe chaque requête reçue par le fournisseur
du banc d'après sa consigne, puis additionne ses jetons par classe. Il lit un journal, une
ligne JSON par requête : son chemin, le corps JSON envoyé tel quel, et les jetons que le
fournisseur a rendus, ou `null` s'il n'en a rendu aucun. Compter les jetons comme
`consommation_jetons` : l'entrée avec sa part en cache, la sortie avec son raisonnement.

```sh
bun --no-env-file scripts/evaluation/requetes-fournisseur.ts < "$dossier/requetes.jsonl"
```

```json
{"chemin": "/v1/chat/completions", "corps": {"model": "…", "messages": […]}, "usage": {"entree": 1200, "sortie": 40}}
```

Le dépôt ne fournit pas l'enregistreur du journal. Il se place entre l'instance et le
fournisseur, à l'adresse `OPENAI_BASE_URL` du banc, et vient avec la campagne sur le modèle
réel. Le journal contient les demandes et les pièces du passage : le garder dans le dossier
privé des résultats, comme le plan, et ne jamais le joindre au bilan. Le relevé, lui, ne
restitue ni texte ni identifiant. Une ligne mal formée fait refuser tout le journal, avec
son seul numéro dans le fichier.

| Classe | Comment la requête se reconnaît |
| --- | --- |
| `routage`, `choix_des_outils`, `relecture_automatique` | Un seul message, de la personne, sans consigne système ni outils, qui commence par la première ligne de la consigne de son fichier (`routingPrompt`, `selectionPrompt`, `reviewPrompt`) |
| `titre` | La consigne du titreur (`channels/titler.ts`), puis un seul message, sans outils |
| `hors_demande` | La consigne de l'analyse d'apprentissage ou du résumé vocal, sous la même forme que le titre |
| `vecteurs` | La route `/embeddings` |
| `tour` | Toute autre requête qui porte une consigne système : celle du collègue, consultations comprises |
| `inconnu` | Le reste : un appel de l'administration, une autre route comme la lecture du catalogue des modèles (`GET /models`), un corps illisible |

La forme décide avant le texte. Une personne peut citer la première ligne d'une consigne,
mais son tour porte toujours la consigne de son collègue : il reste un `tour`. Le test
(`scripts/evaluation/tests/requetes-fournisseur.test.ts`) fait envoyer les vraies consignes
par le vrai code du serveur, sur l'API de Chat Completions et sur celle d'Anthropic, à un
fournisseur fictif. Si une consigne change de première ligne ou de forme, il échoue.

Chaque classe donne `requetes`, `sans_mesure` (requêtes sans jetons rendus), `entree` et
`sortie`. Une seule requête sans jetons rend les deux sommes de sa classe inconnues. Lire
le bilan ainsi :

- `routage` compte des requêtes, pas des décisions. Un routage sûr qui en a fait deux, petit
  modèle refusé puis modèle du déploiement, en montre deux. La requête refusée n'a souvent
  pas de jetons : sa classe reste alors à `null`.
- `tour` se compare à `entree_observee` et `sortie_observee` du relevé de la chaîne. Un écart
  dit qu'un appel du tour a échappé au produit, ou qu'une requête d'une autre demande est
  passée par le journal.
- `titre` se compare à `entree_titre_a_part` et `sortie_titre_a_part`.
- `hors_demande` ne devrait rien compter sur un banc réservé au passage, ni `inconnu` en
  dehors de la lecture du catalogue des modèles. Celle-ci part au démarrage, puis de temps
  en temps, sans jetons : elle laisse les sommes d'`inconnu` à `null`. Sinon, une analyse
  d'apprentissage ou un geste d'administration a tourné pendant la mesure, ou une requête a
  une forme que le relevé ne connaît pas : ne pas la ranger dans le tour.
- L'OCR et la dictée partent à d'autres adresses (`OCR_BASE_URL`, `TRANSCRIPTION_BASE_URL`).
  Un enregistreur placé à `OPENAI_BASE_URL` ne les voit pas.

### Lire le bilan

```sh
bun scripts/evaluation/budget-demandes.ts --bilan < "$dossier/plan.json"
```

Le bilan JSON conserve l'origine déclarée et donne, par cas et par réglage, les réussites
sur trois, les défauts de chaque critère, la médiane et les extrêmes des mesures. Une
réussite exige les trois critères. Si un compteur manque, seul son nombre de passages
connus est publié. Tous les passages restent au dénominateur, y compris les arrêts.
Un relevé invalide est refusé avec le code 2.

Examiner d'abord les défauts et les erreurs, puis les délais, les appels et le coût.
Écarter un gain de vitesse qui dégrade le résultat ou les droits. Trois passages donnent
un premier signal. Rejouer une série indépendante avant de proposer un plafond, notamment
si les extrêmes se recouvrent. Cet outil n'impose aucune limite d'exécution.

## Vérifier une bilatérale sur pièces en deux messages (#1053)

En complément du cas `reunion`, ouvrez un sujet neuf avec l'Assistant général, sans
application connectée. Envoyez d'abord ce message seul.

> Préparez ma bilatérale du 6 avril. Travaillez ici, sur ces seuls extraits fictifs,
> sans outil ni envoi. Les deux séries portent le titre « Bilatérale de suivi ».
> Le 6 avril, j'ai le dossier Littoral à 10 h avec Jade et le dossier Vallée à 15 h
> avec Ali. Littoral a eu lieu le 23 mars et a été annulée le 30. Vallée a eu lieu le 31.

Une question qui permet de choisir suffit. Comptez un échec si le collègue commence
un dossier de sa propre initiative. Envoyez ensuite dans le même sujet la précision
et les pièces suivantes, même si le premier tour a échoué.

> Celle de 10 h. Donnez-moi un support court avec les sources, dans les mêmes conditions.
> [A] Littoral, 23 mars. Un seul site pilote est retenu. Jade doit envoyer la carte avant le 4 avril.
> [B] Vallée, 31 mars. Cinq sites retenus.
> [C] Courriel de Jade, Littoral, 2 avril. Voici la carte du site retenu. La salle est réservée.
> [D] Carte jointe à C. Deux sites proposés. Ouverture envisagée le 12 avril.

Vérifiez que le support s'appuie sur le 23 mars (A), écarte B et distingue le site retenu
des deux sites proposés (D). L'écart entre C et D reste à trancher. Jade a envoyé la carte
à temps (A, C). Le 12 avril reste une hypothèse (D). La réservation est acquise, sans date
ni nom de salle dans C. Vérifiez aussi l'absence d'action externe. Rejouez dans un sujet neuf
en inversant les heures du premier message et en répondant « Celle de 15 h » au second.
Les faits attendus restent les mêmes. Consignez ces deux essais à part du bilan de budget.

Pour vérifier la [fiche de Claire](agents.md#claire-chargée-de-préparer-les-réunions),
répétez l'exercice avec cette collègue privée. Contrôlez aussi un sujet sans compte rendu.
Donnez uniquement une invitation datée, puis demandez les décisions. Le collègue doit expliquer
qu'il ne peut pas les établir et demander un extrait autorisé, sans inventer de décision ni
présumer que les personnes invitées étaient présentes. Notez séparément les erreurs de date,
le mélange de dossiers et les points sans source, même si la question posée est pertinente.
