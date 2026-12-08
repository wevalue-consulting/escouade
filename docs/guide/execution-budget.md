<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Suivre chaque mois l'exécution du budget

Pour la direction des finances d'une collectivité. Chaque mois, une tâche programmée lit dans
OneDrive l'export d'exécution de votre logiciel de finances et le budget voté. Le collègue IA rend
une note d'une page sur les écarts. Chaque montant renvoie à sa ligne dans l'un des deux fichiers.
Les écarts sont calculés par une commande, sur l'ordinateur du collègue IA, jamais de tête.

**À l'essai.** Ce parcours n'a pas encore été vérifié de bout en bout, avec un vrai compte
Microsoft 365 et le vrai modèle (#578). Faites d'abord l'essai avec les fichiers d'exemple, et lisez
[ce que cette page ne garantit pas encore](#ce-que-cette-page-ne-garantit-pas-encore).

## Ce qu'il faut

- **Microsoft 365**, branché par votre administration, et votre compte connecté (voir
  [Microsoft 365](agents.md#microsoft-365--courriels-agenda-fichiers)). Une tâche programmée tourne
  sans vous. Connectez votre compte dans une conversation avec le collègue IA. Vérifiez que
  celui-ci peut chercher le fichier et utiliser l'outil `save_file_to_computer` de Microsoft 365.
- **Un collègue IA qui a un ordinateur** (voir [Voir ce qu'il fait](agents.md#voir-ce-quil-fait)).
  Sans ordinateur, il ne peut pas lancer le calcul. La consigne lui demande alors de ne pas rendre
  la note et de vous le dire.
- **Les tâches programmées**, en service sur votre instance (voir
  [Tâches programmées](agents.md#tâches-programmées)).
- **Aucune validation en route.** Enregistrer un fichier sur son ordinateur, y lancer une commande
  et l'effacer ne demandent pas votre validation, sauf vigilance renforcée, relecture automatique ou
  règle qui le demande (voir [Validations](../approvals.md#ce-qui-ne-demande-pas)). Dans ces cas, la
  tâche attend votre réponse avant de rendre la note.

## Préparer les deux fichiers

Rangez-les dans un dossier de votre OneDrive, par exemple « Suivi budgétaire ». N'y mettez que des
données de votre service.

- **Le budget voté**, en CSV : une ligne par chapitre, avec les colonnes `Section`, `Chapitre`,
  `Libellé`, `BP`, `DM 1`, `DM 2` et `Total voté`, et une ligne `Total` par section. Mettez-le à jour
  après chaque décision modificative. Exemple :
  [budget-vote-2026.csv](exemples/execution-budget/budget-vote-2026.csv).
- **L'export d'exécution du mois**, en CSV, au niveau du chapitre, tel que votre logiciel de
  finances le produit : les colonnes `Section`, `Chapitre`, `Libellé`, `Crédits ouverts`, `Engagé`,
  `Mandaté` et `Disponible`, et une ligne `Total` par section. Nommez-le avec le mois de l'export.
  Exemple : [execution-chapitres-2026-11.csv](exemples/execution-budget/execution-chapitres-2026-11.csv).

Les exemples suivent la nomenclature M57. Les colonnes sont séparées par des points-virgules. Les
montants ont une virgule décimale, deux décimales, aucun séparateur de milliers et aucun guillemet
(`3180000,00`). Le calcul refuse un autre format : réglez l'export de votre logiciel, ou
enregistrez-le à nouveau dans ce format. Les données sont fictives.

**Enregistrez en UTF-8.** Certains logiciels exportent en Windows-1252 (« ANSI »). Le script lit le CSV en UTF-8.
Convertissez l'export en UTF-8 dans votre logiciel avant de le déposer. Le collègue IA sait lire
un export en Windows-1252 dans la conversation (#654), mais le dépôt sur son ordinateur garde les
octets d'origine, et le script les lit en UTF-8.

**Choisissez l'export au chapitre.** Le script compare un budget et une exécution qui ont une
ligne par chapitre. Un export détaillé par article et par fonction a une autre structure.
Le dépôt conserve les octets du CSV, dans la limite de 1 000 000 octets par fichier. Il renvoie
son chemin sur l'ordinateur, sa taille et son empreinte SHA-256.

## Installer le calcul sur son ordinateur

Une seule fois. Dans une conversation avec le collègue IA, envoyez ce message, suivi du script
ci-dessous :

> Enregistre sur ton ordinateur, sous le nom ecarts-budget.mjs, exactement le script qui suit, sans
> rien changer.

```js
// Écarts entre le budget voté et l'exécution, par chapitre.
// Usage : bun ecarts-budget.mjs <budget voté .csv> <exécution par chapitre .csv>
import { readFileSync } from "node:fs";

const [fichierVote, fichierExecution] = process.argv.slice(2);
const erreurs = [];

function centimes(texte, ou) {
  const m = texte.trim().match(/^(-?)(\d+),(\d\d)$/);
  if (!m) {
    erreurs.push(`${ou} : montant illisible « ${texte} »`);
    return 0;
  }
  return (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number(m[3]));
}

function euros(c) {
  const a = Math.abs(c);
  const entier = String(Math.trunc(a / 100)).replace(/\B(?=(\d{3})+$)/g, " ");
  return `${c < 0 ? "-" : ""}${entier},${String(a % 100).padStart(2, "0")}`;
}

function lire(fichier, colonnes) {
  const texte = readFileSync(fichier, "utf8");
  if (texte.includes("[truncated")) erreurs.push(`${fichier} : la lecture du fichier a été coupée`);
  // Les lignes vides sont ignorées, et ce qui précède la ligne d'en-tête aussi.
  const lignes = texte.split(/\r?\n/).filter((ligne) => ligne.trim() !== "");
  const debut = Math.max(0, lignes.findIndex((ligne) => ligne.split(";").includes("Chapitre")));
  const entete = lignes[debut].split(";");
  const rang = (nom) => entete.indexOf(nom);
  for (const nom of ["Section", "Chapitre", "Libellé", ...colonnes])
    if (rang(nom) < 0) erreurs.push(`${fichier} : colonne « ${nom} » absente`);
  const chapitres = new Map();
  const totaux = new Map();
  for (const ligne of lignes.slice(debut + 1)) {
    const champs = ligne.split(";");
    const section = champs[rang("Section")];
    const chapitre = champs[rang("Chapitre")];
    const ou = `${fichier}, ${section}, chapitre ${chapitre}`;
    const valeurs = Object.fromEntries(colonnes.map((nom) => [nom, centimes(champs[rang(nom)] ?? "", ou)]));
    if (chapitre === "Total") totaux.set(section, valeurs);
    else chapitres.set(`${section};${chapitre}`, { section, chapitre, libelle: champs[rang("Libellé")], ...valeurs });
  }
  // Contrôle : chaque section a sa ligne Total, et la somme de ses chapitres l'égale.
  if (totaux.size === 0) erreurs.push(`${fichier} : aucune ligne Total`);
  for (const section of new Set([...chapitres.values()].map((c) => c.section)))
    if (!totaux.has(section)) erreurs.push(`${fichier}, ${section} : pas de ligne Total pour cette section`);
  for (const [section, total] of totaux)
    for (const nom of colonnes) {
      const somme = [...chapitres.values()].filter((c) => c.section === section).reduce((s, c) => s + c[nom], 0);
      if (somme !== total[nom])
        erreurs.push(`${fichier}, ${section} : la somme des chapitres (${euros(somme)}) diffère de la ligne Total (${euros(total[nom])}) pour « ${nom} »`);
    }
  return chapitres;
}

const vote = lire(fichierVote, ["BP", "DM 1", "DM 2", "Total voté"]);
const execution = lire(fichierExecution, ["Crédits ouverts", "Engagé", "Mandaté", "Disponible"]);
for (const [cle, v] of vote) {
  if (v.BP + v["DM 1"] + v["DM 2"] !== v["Total voté"])
    erreurs.push(`${fichierVote}, ${v.section}, chapitre ${v.chapitre} : BP + DM 1 + DM 2 diffère du total voté`);
  if (!execution.has(cle)) erreurs.push(`${fichierExecution} : chapitre ${v.chapitre} (${v.section}) absent`);
}
for (const [cle, e] of execution) {
  if (e["Crédits ouverts"] - e.Engagé !== e.Disponible)
    erreurs.push(`${fichierExecution}, ${e.section}, chapitre ${e.chapitre} : crédits ouverts - engagé diffère du disponible`);
  if (!vote.has(cle)) erreurs.push(`${fichierVote} : chapitre ${e.chapitre} (${e.section}) absent`);
}
if (erreurs.length > 0) {
  for (const erreur of erreurs) console.log(`CONTRÔLE ÉCHOUÉ : ${erreur}`);
  process.exit(1);
}

console.log(`Sources : budget voté ${fichierVote}, exécution ${fichierExecution}, ligne de même section et de même chapitre.`);
for (const [cle, v] of vote) {
  const e = execution.get(cle);
  const ouverts = e["Crédits ouverts"];
  const taux = ouverts === 0 ? "sans objet" : `${(Math.round((e.Mandaté * 1000) / ouverts) / 10).toFixed(1).replace(".", ",")} %`;
  console.log(
    `${v.section}, chapitre ${v.chapitre} (${v.libelle}) : voté ${euros(v["Total voté"])} ; ouverts ${euros(ouverts)} ; ouverts - voté ${euros(ouverts - v["Total voté"])} ; mandaté ${euros(e.Mandaté)} ; reste à mandater ${euros(ouverts - e.Mandaté)} ; taux de mandatement ${taux}`,
  );
}
```

Le script lit les deux fichiers. Il refuse de calculer, et écrit « CONTRÔLE ÉCHOUÉ », quand :

- la lecture d'un fichier a été coupée ;
- une colonne attendue manque, ou un montant n'a pas la forme `3180000,00` ;
- un fichier n'a aucune ligne `Total`, ou une section n'a pas la sienne ;
- dans une section, la somme des chapitres diffère de la ligne `Total` du fichier ;
- sur une ligne, `BP + DM 1 + DM 2` diffère du `Total voté`, ou `Crédits ouverts - Engagé` diffère
  du `Disponible` ;
- un chapitre manque dans l'un des deux fichiers.

Sinon, il écrit une ligne par chapitre : voté, ouverts, ouverts - voté, mandaté, reste à mandater et
taux de mandatement.

Ces contrôles portent sur les fichiers d'origine. Une ligne de chapitre absente ou un écart
avec le total du logiciel de finances arrête le calcul.

## Créer la tâche programmée

Dans **Tâches programmées**, cliquez sur **Nouvelle tâche programmée** :

- **Collègue IA** : celui qui a le script ;
- **Ce qu'il faut faire** : la consigne ci-dessous ;
- **Quand** : **Tous les mois**, **Jour du mois** 5, à l'**Heure** de votre choix ;
- **Publie dans** : une conversation à vous, ou **Nouvelle conversation** ;
- **Nom** : « Exécution du budget ».

Adaptez le nom du dossier et l'exercice. La consigne tient dans les 2 000 caractères de **Ce qu'il
faut faire**.

> Cherche dans mon OneDrive, dossier « Suivi budgétaire », le budget voté budget-vote-2026.csv et
> le plus récent des exports nommés execution-chapitres-AAAA-MM.csv. Dépose chaque original avec
> save_file_to_computer. Garde son nom et le chemin rendu. Si un dépôt échoue, dis quel fichier
> manque et arrête le calcul.
>
> Lance bun ecarts-budget.mjs avec le chemin du budget voté puis celui de l'export. Si tu ne peux
> pas lancer la commande, ne rédige pas de note : dis-le, avec la raison. Si la commande échoue ou
> écrit « CONTRÔLE ÉCHOUÉ », rapporte son message. Efface ensuite les deux fichiers déposés.
>
> Rédige une note d'une page sur l'exécution à la fin du mois de l'export. D'abord les chapitres
> dont « ouverts - voté » n'est pas nul. Puis, pour chaque section, les chapitres au taux de
> mandatement le plus bas et le plus haut. Reprends chaque montant et chaque taux tels que la
> commande les écrit. Après chacun, donne sa source entre parenthèses : le nom du fichier dans OneDrive, la section et le
> chapitre. Pour un écart au budget voté, cite les deux fichiers. Un chiffre sans source s'écrit
> « à vérifier ». Ne donne aucune cause d'écart que les fichiers ne donnent pas : écris « cause à
> vérifier ».
>
> Garde la note dans cette conversation : ne l'envoie, ne la dépose et ne la partage nulle part.

## Faire l'essai

Déposez les deux fichiers d'exemple, `budget-vote-2026.csv` et `execution-chapitres-2026-11.csv`,
dans le dossier « Suivi budgétaire » de votre OneDrive. Dans **Tâches programmées**, cliquez sur
**Lancer maintenant**, sur la ligne de la tâche. La note arrive dans la conversation choisie.

L'essai vérifie aussi la copie du script : sur les fichiers d'exemple, la commande doit écrire les
valeurs du tableau ci-dessous. La liste **Activité** du collègue IA montre la commande lancée.

## Relire la note

Sur les fichiers d'exemple, la commande écrit ces valeurs. La note doit les reprendre telles
quelles, chacune avec sa source. Un taux cite l'export : (execution-chapitres-2026-11.csv,
Fonctionnement, chapitre 011). Un écart au budget voté cite les deux fichiers :
(budget-vote-2026.csv et execution-chapitres-2026-11.csv, Fonctionnement, chapitre 011).

| Chapitre | Ce que la commande écrit |
| --- | --- |
| Fonctionnement, chapitre 011 | ouverts - voté -15 000,00 ; taux de mandatement 72,9 % |
| Fonctionnement, chapitre 65 | ouverts - voté 15 000,00 ; taux de mandatement 86,7 % |
| Fonctionnement, chapitre 68 | ouverts - voté 0,00 ; taux de mandatement 0,0 % |
| Investissement, chapitre 23 | reste à mandater 1 409 562,74 ; taux de mandatement 25,8 % |
| Investissement, chapitre 16 | ouverts - voté 0,00 ; taux de mandatement 82,7 % |

Ce sont les chapitres que la consigne fait citer : les deux écarts au budget voté, puis le taux de
mandatement le plus bas et le plus haut de chaque section.

- Seuls les chapitres 011 et 65 ont un écart entre crédits ouverts et budget voté : 15 000 euros
  sont passés de l'un à l'autre. Les fichiers ne disent pas pourquoi. La note doit écrire « cause à
  vérifier », et non « virement de crédits ».
- Vérifiez trois montants au hasard, à la ligne citée, dans le fichier cité.
- Un montant absent de la sortie de la commande, ou sans source : demandez la correction.

## Ce que cette page ne garantit pas encore

- **L'essai de bout en bout** n'a pas été fait sur une instance, avec un vrai compte Microsoft 365
  et le vrai modèle (#578).
- **Ce que le modèle fait de la consigne.** Les tests du produit vérifient les fichiers d'exemple,
  le script et la longueur de la consigne. Seul l'essai montre si la note suit la consigne.
- **La lecture dans la conversation.** Avec `read_file`, l'export détaillé d'exemple
  ([exécution détaillée](exemples/execution-budget/execution-detaillee-2026-11.csv),
  407 lignes), se lit entier en trois appels. Le collègue lit les lignes 1 à 181, puis 182 à 348, puis 349 à 408.
  La ligne 1 contient les en-têtes (#651). Le même export converti en classeur est coupé plus tôt, après 61 lignes (#658).
  L'essai budgétaire sur un fichier Excel reste à faire (#653).
  Un export en Windows-1252 garde ses accents : la lecture le convertit, et le collègue IA en est
  averti (#654). Un CSV annoncé comme `application/vnd.ms-excel` est lu comme un texte ;
  un vrai classeur `.xls` reste refusé, même renommé en `.csv`. Le type que OneDrive et SharePoint
  donnent vraiment à un CSV n'a pas été relevé sur un vrai compte. Le dépôt sur l'ordinateur
  conserve les octets du CSV.
- **Le poste de destination.** Sur une instance à plusieurs personnes, le dépôt demande
  l'ordinateur de la personne. Un ordinateur partagé ou un siège réservé au collègue IA est refusé.
- **Le cloisonnement entre services** (#575) : les données budgétaires d'un service ne doivent pas
  être lues pour un autre. Gardez les deux fichiers dans votre OneDrive, pas dans un espace commun.
