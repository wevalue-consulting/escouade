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
| `too_many_tools`, `too_long`, `too_large` | Pas de rejeu : le passage compte, raté. |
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
