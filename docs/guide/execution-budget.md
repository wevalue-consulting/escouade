<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Suivre chaque mois l'exécution du budget

Pour la direction des finances d'une collectivité. Chaque mois, une tâche programmée lit dans
OneDrive l'export d'exécution de votre logiciel de finances et le budget voté, en CSV ou en classeur
Excel. Le collègue IA rend une note d'une page sur les écarts. Chaque montant renvoie à sa ligne
dans l'un des deux fichiers, et à sa cellule dans un classeur. Les écarts sont calculés par une
commande, sur l'ordinateur du collègue IA, jamais de tête.

**À l'essai.** Ce parcours n'a pas encore été vérifié de bout en bout, avec un vrai compte
Microsoft 365 et le vrai modèle (#578, et #653 pour les classeurs). Faites d'abord l'essai avec les
fichiers d'exemple, et lisez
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
octets d'origine, et le script les lit en UTF-8. Un classeur n'est pas concerné.

**Choisissez l'export au chapitre.** Le script compare un budget et une exécution qui ont une
ligne par chapitre. Un export détaillé par article et par fonction a une autre structure.
Le dépôt conserve les octets du fichier, dans la limite de 1 000 000 octets par fichier. Il renvoie
son chemin sur l'ordinateur, sa taille et son empreinte SHA-256.

### Avec des classeurs Excel

Le script lit aussi un classeur Excel (`.xlsx`), déposé tel quel (#653). Exemples :
[budget-vote-2026.xlsx](exemples/execution-budget/budget-vote-2026.xlsx), feuille « Budget », aux
totaux en formules, et
[execution-chapitres-2026-11.xlsx](exemples/execution-budget/execution-chapitres-2026-11.xlsx),
feuille « Exécution ». Ce sont les deux CSV d'exemple, cellule pour cellule.

- **Les mêmes colonnes**, dans la première feuille visible qui a une colonne `Chapitre`. Les lignes
  au-dessus de l'en-tête sont ignorées. Une feuille masquée n'est pas lue.
- **Les montants sont des nombres**, à deux décimales au plus, au format nombre ou monétaire. Un
  montant au format date ou heure arrête le calcul : la lecture de Microsoft 365 le montre comme une
  date. Excel enregistre souvent un montant décimal sur 17 chiffres : `2316758,05` devient
  `2316758.0499999998` dans le fichier. Le script l'arrondit au centime. La lecture du classeur dans
  la conversation le rend comme Excel l'affiche, `2316758.05`, à 15 chiffres au plus (#1374).
- **Les codes de chapitre sont du texte** : `011`, pas `11`. Donnez le format Texte à la colonne
  avant de saisir. Un code saisi comme un nombre perd son zéro, et le chapitre manque alors dans
  l'autre fichier.
- **Une formule compte pour la valeur que le classeur a enregistrée.** Ni le script ni la lecture
  de Microsoft 365 ne la recalculent. Après une modification, enregistrez le classeur dans Excel ou
  LibreOffice. Une formule sans valeur enregistrée arrête le calcul.
- **L'ancien format `.xls`** n'est pas lu : enregistrez-le en `.xlsx`.

Dans la consigne de la tâche programmée, remplacez `.csv` par `.xlsx` dans les deux noms de
fichiers.

**Une formule d'écart ne remplace pas la commande.** Un classeur de suivi peut calculer ses écarts
par des formules (`=F2-I2`). Lu dans la conversation, il donne chaque formule avec la valeur que le
fichier a enregistrée, sans la recalculer. Cette valeur peut être absente, ou périmée : calcul
manuel, ou classeur écrit par un programme qui ne calcule pas les formules. Le collègue IA la
recopierait sans le voir. Le script, lui, refait chaque écart à partir des montants. Ses contrôles
arrêtent le calcul quand un total voté, un disponible ou une ligne `Total` enregistrés ne
correspondent plus aux montants de leur ligne ou de leur section. Une valeur périmée qui reste
cohérente avec les autres passe, elle : voir [ce que le script ne voit pas](#ce-que-le-script-ne-voit-pas).
La note demande aussi le taux de
mandatement le plus bas et le plus haut de chaque section : un choix que le collègue IA ferait de
tête. Gardez donc la commande, avec ou sans formules dans le classeur.

## Installer le calcul sur son ordinateur

Une seule fois. Dans une conversation avec le collègue IA, envoyez ce message, suivi du script
ci-dessous :

> Enregistre sur ton ordinateur, sous le nom ecarts-budget.mjs, exactement le script qui suit, sans
> rien changer.

```js
// Écarts entre le budget voté et l'exécution, par chapitre.
// Usage : bun ecarts-budget.mjs <budget voté> <exécution par chapitre>, chacun en .csv ou en .xlsx
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const [fichierVote, fichierExecution] = process.argv.slice(2);
const erreurs = [];
let classeurs = false;

// Un montant en centimes : en CSV, de la forme 3180000,00 ; dans un classeur, un nombre à deux
// décimales au plus, qui n'a pas le format d'une date.
function centimes({ valeur = "", cellule, nombre, date } = {}, ou) {
  const m = valeur.trim().match(/^(-?)(\d+),(\d\d)$/);
  const c = nombre ? Number(valeur) * 100 : m ? (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number(m[3])) : Number.NaN;
  if (date) erreurs.push(`${ou} : montant au format date en ${cellule}`);
  else if (Math.abs(c - Math.round(c)) <= 0.001) return Math.round(c);
  else if (cellule && valeur === "") erreurs.push(`${ou} : formule sans valeur enregistrée en ${cellule}`);
  else erreurs.push(`${ou} : montant illisible « ${valeur} »${cellule ? ` en ${cellule}` : ""}`);
  return 0;
}

function euros(c) {
  const a = Math.abs(c);
  const entier = String(Math.trunc(a / 100)).replace(/\B(?=(\d{3})+$)/g, " ");
  return `${c < 0 ? "-" : ""}${entier},${String(a % 100).padStart(2, "0")}`;
}

// Un classeur Excel (.xlsx) est une archive ZIP de fichiers XML, 1 000 au plus. Rend de quoi en
// lire un, par son nom. Seuls les fichiers lus sont décompressés, 10 000 000 octets au plus en tout :
// un classeur au chapitre en fait quelques dizaines de milliers.
function archive(octets) {
  const entrees = new Map();
  const fin = octets.lastIndexOf(Buffer.from("504b0506", "hex"));
  if (fin < 0) throw new Error("archive incomplète");
  const nombre = octets.readUInt16LE(fin + 10);
  if (nombre > 1000) throw new Error("trop de fichiers");
  for (let n = 0, p = octets.readUInt32LE(fin + 16); n < nombre; n++) {
    const longueur = octets.readUInt16LE(p + 28);
    const nom = octets.toString("utf8", p + 46, p + 46 + longueur);
    if (entrees.has(nom)) throw new Error("fichier en double");
    entrees.set(nom, p);
    p += 46 + longueur + octets.readUInt16LE(p + 30) + octets.readUInt16LE(p + 32);
  }
  let reste = 10_000_000;
  return (nom) => {
    const p = entrees.get(nom);
    if (p === undefined) return undefined;
    const local = octets.readUInt32LE(p + 42);
    const debut = local + 30 + octets.readUInt16LE(local + 26) + octets.readUInt16LE(local + 28);
    const donnees = octets.subarray(debut, debut + octets.readUInt32LE(p + 20));
    const methode = octets.readUInt16LE(p + 10);
    if (methode !== 0 && methode !== 8) throw new Error("compression inconnue");
    const contenu = methode === 8 ? inflateRawSync(donnees, { maxOutputLength: reste }) : donnees;
    reste -= contenu.length;
    if (reste <= 0) throw new Error("classeur trop grand");
    const xml = contenu.toString("utf8");
    // Excel n'écrit ni commentaire, ni section CDATA, ni DTD : le script ne les lit pas.
    if (xml.includes("<!")) throw new Error("XML non lu");
    return xml;
  };
}

// Les éléments XML d'un nom, préfixés ou non (<c> ou <x:c>), un à un : leurs attributs et leur
// contenu. Un élément qui n'est pas fermé avant l'ouverture suivante du même nom n'est pas lu.
function* elements(xml = "", nom) {
  const ouverture = new RegExp(`<(?:\\w+:)?${nom}\\b([^<>]*?)(/?)>`, "g");
  const fermeture = new RegExp(`</(?:\\w+:)?${nom}\\s*>`, "g");
  let f = { index: -1 };
  for (let o = ouverture.exec(xml); o; ) {
    const debut = ouverture.lastIndex;
    const suivante = ouverture.exec(xml);
    if (o[2]) yield [o[1], ""];
    else {
      // La fermeture qui suit, cherchée une seule fois pour toutes les ouvertures qui la précèdent.
      if (f && f.index < debut) {
        fermeture.lastIndex = debut;
        f = fermeture.exec(xml);
      }
      if (f && f.index < (suivante?.index ?? Infinity)) yield [o[1], xml.slice(debut, f.index)];
    }
    o = suivante;
  }
}
const dernier = (xml, nom) => [...elements(xml, nom)].at(-1)?.[1];
const attribut = (attributs, nom) => attributs.match(new RegExp(`\\s${nom}="([^"]*)"`))?.[1];
const texteXml = (xml = "") =>
  xml.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) =>
    e[0] === "#" ? String.fromCodePoint(Number(`0${e.slice(1)}`)) : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e]);
// Le texte d'une chaîne, sans sa lecture phonétique (<rPh>), comme la lecture de Microsoft 365.
const texteDe = (xml = "") =>
  Array.from(elements(xml.replace(/<(\w+:)?rPh\b[\s\S]*?(<\/(\w+:)?rPh>|$)/g, ""), "t"), ([, t]) => texteXml(t)).join("");

// Les lignes d'une feuille, 100 000 valeurs au plus. Chaque valeur garde sa colonne (A : 1) et sa
// cellule, écrite comme Excel l'écrit : Exécution!H12, 'Budget voté'!I3. Chaque cellule est dans sa
// ligne, après la précédente, au plus en XFD1048576 : sinon, le classeur est mal formé.
function lignesDeLaFeuille(xml, nom, chaines, dates) {
  const feuille = /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(nom) ? nom : `'${nom.replaceAll("'", "''")}'`;
  const lignes = [];
  let numero = 0;
  let valeurs = 0;
  for (const [attributsLigne, contenuLigne] of elements(xml, "row")) {
    const r = Number.parseInt(attribut(attributsLigne, "r"), 10);
    numero = r > numero && r <= 1048576 ? r : numero + 1;
    const ligne = [];
    let colonne = 0;
    for (const [attributs, contenu] of elements(contenuLigne, "c")) {
      // La colonne de la cellule (A : 1), 0 sans adresse.
      const adresse = attribut(attributs, "r")?.match(/^([A-Z]{1,3})([1-9]\d{0,6})$/);
      const suivante = adresse ? [...adresse[1]].reduce((n, lettre) => n * 26 + lettre.charCodeAt(0) - 64, 0) : 0;
      if (suivante <= colonne || suivante > 16384 || Number(adresse[2]) !== numero || numero > 1048576)
        throw new Error("cellule mal placée");
      colonne = suivante;
      const type = attribut(attributs, "t") ?? "n";
      // La dernière valeur de la cellule, comme la lecture de Microsoft 365.
      const v = texteXml(dernier(contenu, "v"));
      const valeur = type === "s" ? (chaines[Number.parseInt(v, 10)] ?? "") : type === "inlineStr" ? texteDe(dernier(contenu, "is")) : v;
      if (valeur === "" && dernier(contenu, "f") === undefined) continue;
      if (++valeurs > 100_000) throw new Error("trop de valeurs");
      const nombre = type === "n" && /^-?(\d+\.?\d*|\.\d+)(E[+-]?\d+)?$/i.test(valeur.trim());
      const date = nombre && dates[Number.parseInt(attribut(attributs, "s"), 10) || 0] === true;
      ligne.push({ valeur, colonne, nombre, date, cellule: `${feuille}!${adresse[0]}` });
    }
    if (ligne.length > 0) lignes.push(ligne);
  }
  return lignes;
}

// Les lignes d'un classeur : celles de la première feuille visible qui a une colonne « Chapitre »,
// sinon de la première feuille visible.
function lignesDuClasseur(octets) {
  const extraire = archive(octets);
  const partie = (cible = "") => extraire(cible.startsWith("/") ? cible.slice(1) : `xl/${cible}`);
  const cibles = new Map(Array.from(elements(partie("_rels/workbook.xml.rels"), "Relationship"), ([a]) => [attribut(a, "Id"), attribut(a, "Target")]));
  const chaines = Array.from(elements(partie("sharedStrings.xml"), "si"), ([, si]) => texteDe(si));
  // Pour chaque style de cellule, si son format de nombre est une date ou une heure, comme la
  // lecture de Microsoft 365 le reconnaît : un format intégré de date, ou un format écrit qui a une
  // lettre de date hors des textes entre guillemets, des caractères échappés et des crochets
  // ([Red]), sauf ceux d'une durée ([h]).
  const styles = partie("styles.xml");
  const formats = new Map(Array.from(elements(styles, "numFmt"), ([a]) => [attribut(a, "numFmtId"), texteXml(attribut(a, "formatCode"))]));
  const dates = Array.from(elements(dernier(styles, "cellXfs"), "xf"), ([a]) => {
    const id = attribut(a, "numFmtId") ?? "0";
    if (!formats.has(id)) return /^(1[4-9]|2[0-2]|2[7-9]|3[0-6]|4[5-7]|5[0-8])$/.test(id);
    return /[ymdhs]/i.test(formats.get(id).replace(/"[^"]*"|\\.|\[(?!(h+|m+|s+)\])[^\]]*\]/gi, ""));
  });
  let premiere;
  for (const [a] of elements(partie("workbook.xml"), "sheet")) {
    if (["hidden", "veryHidden"].includes(attribut(a, "state"))) continue;
    const nom = texteXml(attribut(a, "name")).replace(/\s+/g, " ").trim();
    const lignes = lignesDeLaFeuille(partie(cibles.get(attribut(a, "r:id"))), nom, chaines, dates);
    if (lignes.some((ligne) => ligne.some((champ) => champ.valeur === "Chapitre"))) return lignes;
    premiere ??= lignes;
  }
  if (!premiere) throw new Error("aucune feuille visible");
  return premiere;
}

// Les lignes d'un fichier, chaque champ avec sa valeur, et sa cellule dans un classeur.
function lignesDe(fichier) {
  const octets = readFileSync(fichier);
  if (octets.subarray(0, 4).equals(Buffer.from("504b0304", "hex"))) {
    classeurs = true;
    try {
      return lignesDuClasseur(octets);
    } catch {
      erreurs.push(`${fichier} : classeur illisible`);
      return [];
    }
  }
  const texte = octets.toString("utf8");
  if (texte.includes("[truncated")) erreurs.push(`${fichier} : la lecture du fichier a été coupée`);
  // Les lignes vides sont ignorées.
  return texte
    .split(/\r?\n/)
    .filter((ligne) => ligne.trim() !== "")
    .map((ligne) => ligne.split(";").map((valeur, colonne) => ({ valeur, colonne })));
}

function lire(fichier, colonnes) {
  const lignes = lignesDe(fichier);
  // Un fichier au chapitre a quelques centaines de lignes.
  if (lignes.length > 10_000) {
    erreurs.push(`${fichier} : plus de 10 000 lignes`);
    return new Map();
  }
  // Ce qui précède la ligne d'en-tête est ignoré.
  const debut = Math.max(0, lignes.findIndex((ligne) => ligne.some((champ) => champ.valeur === "Chapitre")));
  // La colonne de chaque nom de l'en-tête : la première qui le porte.
  const rangs = new Map();
  for (const { valeur, colonne } of lignes[debut] ?? []) if (!rangs.has(valeur)) rangs.set(valeur, colonne);
  for (const nom of ["Section", "Chapitre", "Libellé", ...colonnes])
    if (!rangs.has(nom)) erreurs.push(`${fichier} : colonne « ${nom} » absente`);
  const chapitres = new Map();
  const totaux = new Map();
  for (const champs of lignes.slice(debut + 1)) {
    const champ = (nom) => champs.find((c) => c.colonne === rangs.get(nom)) ?? {};
    const section = champ("Section").valeur;
    const chapitre = champ("Chapitre").valeur;
    const ou = `${fichier}, ${section}, chapitre ${chapitre}`;
    const valeurs = Object.fromEntries(colonnes.map((nom) => [nom, centimes(champ(nom), ou)]));
    const cellules = Object.fromEntries(colonnes.map((nom) => [nom, champ(nom).cellule]));
    if (chapitre === "Total") totaux.set(section, valeurs);
    else chapitres.set(`${section};${chapitre}`, { section, chapitre, libelle: champ("Libellé").valeur, cellules, ...valeurs });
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

// Les cellules d'où vient un montant, entre parenthèses, quand chacune vient d'un classeur.
const source = (separateur, ...cellules) => (cellules.every(Boolean) ? ` (${cellules.join(separateur)})` : "");
console.log(
  `Sources : budget voté ${fichierVote}, exécution ${fichierExecution}, ligne de même section et de même chapitre.${classeurs ? " Entre parenthèses, les cellules : celle de « voté » dans le budget voté, les autres dans l'exécution." : ""}`,
);
for (const [cle, v] of vote) {
  const e = execution.get(cle);
  const ouverts = e["Crédits ouverts"];
  const [cv, co, cm] = [v.cellules["Total voté"], e.cellules["Crédits ouverts"], e.cellules.Mandaté];
  const taux = ouverts === 0 ? "sans objet" : `${(Math.round((e.Mandaté * 1000) / ouverts) / 10).toFixed(1).replace(".", ",")} %`;
  console.log(
    `${v.section}, chapitre ${v.chapitre} (${v.libelle}) : voté ${euros(v["Total voté"])}${source("", cv)} ; ouverts ${euros(ouverts)}${source("", co)} ; ouverts - voté ${euros(ouverts - v["Total voté"])}${source(" - ", co, cv)} ; mandaté ${euros(e.Mandaté)}${source("", cm)} ; reste à mandater ${euros(ouverts - e.Mandaté)}${source(" - ", co, cm)} ; taux de mandatement ${taux}${source(" / ", cm, co)}`,
  );
}
```

Le script lit les deux fichiers, en CSV ou en classeur Excel. Il refuse de calculer, et écrit
« CONTRÔLE ÉCHOUÉ », quand :

- la lecture d'un fichier a été coupée, ou un classeur ne se lit pas (voir plus bas) ;
- un fichier a plus de 10 000 lignes : ce n'est pas un fichier au chapitre ;
- une colonne attendue manque, ou un montant n'a pas la forme `3180000,00` (dans un classeur : n'est
  pas un nombre à deux décimales au plus, ou a le format d'une date) ;
- dans un classeur, une formule n'a pas de valeur enregistrée ;
- un fichier n'a aucune ligne `Total`, ou une section n'a pas la sienne ;
- dans une section, la somme des chapitres diffère de la ligne `Total` du fichier ;
- sur une ligne, `BP + DM 1 + DM 2` diffère du `Total voté`, ou `Crédits ouverts - Engagé` diffère
  du `Disponible` ;
- un chapitre manque dans l'un des deux fichiers.

Sinon, il écrit une ligne par chapitre : voté, ouverts, ouverts - voté, mandaté, reste à mandater et
taux de mandatement. Avec des classeurs, chaque montant est suivi de sa cellule, et chaque écart ou
taux des cellules dont il vient : `ouverts - voté -15 000,00 (Exécution!F2 - Budget!I2)`.

Ces contrôles portent sur les fichiers d'origine. Une ligne de chapitre absente ou un écart
avec le total du logiciel de finances arrête le calcul.

Un classeur ne se lit pas quand son archive est abîmée ou démesurée : deux fichiers du même nom,
plus de 1 000 fichiers, plus de 10 000 000 octets une fois décompressés, une feuille de plus de
100 000 valeurs. Il ne se lit pas non plus quand une cellule n'a pas d'adresse, est en double, vient
avant la précédente, n'est pas dans sa ligne ou dépasse la dernière cellule d'une feuille (XFD1048576). Excel n'écrit pas de tels
fichiers. La lecture de Microsoft 365, elle, s'arrête à la première cellule en double ou hors
d'ordre, et le dit (#1030). Seule la première feuille visible qui a une colonne `Chapitre` est
lue : une feuille masquée ne l'est jamais. Le script ne décompresse que ce qu'il lit. Ces bornes
tiennent son calcul sous deux secondes, même sur un classeur piégé.

### Ce que le script ne voit pas

- **Une valeur périmée qui reste cohérente.** Les contrôles comparent les montants d'une ligne, et
  ceux d'une section à leur ligne `Total`. Un montant tiré par formule d'une autre cellule, d'une
  autre feuille ou d'un autre classeur, et enregistré avant une correction de sa source, passe sans
  rien dire si les totaux ont été enregistrés en même temps que lui. Un classeur qui demande à être
  recalculé à son ouverture n'est pas remarqué non plus. Ouvrez et enregistrez le classeur dans
  Excel ou LibreOffice juste avant de le déposer.
- **Une ligne ou une colonne masquée** est lue comme les autres. La lecture de Microsoft 365 la lit
  aussi, et marque chacune de ses valeurs « (masquée) ».
- **Le mois et l'exercice.** Le script ne vérifie pas que l'export est celui du mois attendu, ni que
  les deux fichiers portent sur le même exercice.

## Créer la tâche programmée

Dans **Tâches programmées**, cliquez sur **Nouvelle tâche programmée** :

- **Collègue IA** : celui qui a le script ;
- **Ce qu'il faut faire** : la consigne ci-dessous ;
- **Quand** : **Tous les mois**, **Jour du mois** 5, à l'**Heure** de votre choix ;
- **Publie dans** : une conversation à vous, ou **Nouvelle conversation** ;
- **Nom** : « Exécution du budget ».

Adaptez le nom du dossier et l'exercice, et l'extension des fichiers pour des classeurs (`.xlsx`).
La consigne tient dans les 2 000 caractères de **Ce qu'il faut faire**.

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
> commande les écrit. Après chacun, donne sa source entre parenthèses : le nom du fichier dans
> OneDrive, la section, le chapitre, et les cellules que la commande écrit, s'il y en a. Pour un
> écart au budget voté, cite les deux fichiers. Un chiffre sans source s'écrit « à vérifier ». Ne
> donne aucune cause d'écart que les fichiers ne donnent pas : écris « cause à vérifier ».
>
> Garde la note dans cette conversation : ne l'envoie, ne la dépose et ne la partage nulle part.

## Faire l'essai

Déposez les deux fichiers d'exemple, `budget-vote-2026.csv` et `execution-chapitres-2026-11.csv`,
dans le dossier « Suivi budgétaire » de votre OneDrive. Dans **Tâches programmées**, cliquez sur
**Lancer maintenant**, sur la ligne de la tâche. La note arrive dans la conversation choisie.

Pour l'essai sur des classeurs, déposez `budget-vote-2026.xlsx` et
`execution-chapitres-2026-11.xlsx`, et remplacez `.csv` par `.xlsx` dans la consigne.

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

Avec les classeurs d'exemple, la commande écrit les mêmes valeurs, chacune suivie de ses cellules,
et la note les reprend à la fin de la source. Pour le chapitre 011, la commande écrit
`ouverts - voté -15 000,00 (Exécution!F2 - Budget!I2)` et
`taux de mandatement 72,9 % (Exécution!H2 / Exécution!F2)`. La note cite l'écart
(budget-vote-2026.xlsx et execution-chapitres-2026-11.xlsx, Fonctionnement, chapitre 011, Exécution!F2 - Budget!I2),
et le taux
(execution-chapitres-2026-11.xlsx, Fonctionnement, chapitre 011, Exécution!H2 / Exécution!F2).
Une cellule s'écrit comme dans une formule d'Excel : la feuille, un `!`, la colonne et la ligne. La
cellule de « voté » est dans le budget voté, les autres dans l'export.

- Seuls les chapitres 011 et 65 ont un écart entre crédits ouverts et budget voté : 15 000 euros
  sont passés de l'un à l'autre. Les fichiers ne disent pas pourquoi. La note doit écrire « cause à
  vérifier », et non « virement de crédits ».
- Vérifiez trois montants au hasard, à la ligne ou à la cellule citée, dans le fichier cité.
- Un montant absent de la sortie de la commande, ou sans source : demandez la correction.

## Ce que cette page ne garantit pas encore

- **L'essai de bout en bout** n'a pas été fait sur une instance, avec un vrai compte Microsoft 365
  et le vrai modèle (#578 pour les CSV, #653 pour les classeurs).
- **Ce que le modèle fait de la consigne.** Les tests du produit vérifient les fichiers d'exemple,
  le script et la longueur de la consigne. Pour les classeurs, ils vérifient aussi, contre un faux
  OneDrive, que chaque montant écrit par la commande est à la cellule qu'elle cite, telle que la
  lecture de Microsoft 365 la donne. Seul l'essai montre si la note suit la consigne.
- **Les classeurs d'exemple** sont faits par les tests, à partir des CSV. Leur ouverture dans
  Excel et dans OneDrive fait partie de l'essai (#653).
- **La lecture dans la conversation.** Avec `read_file`, l'export détaillé d'exemple
  ([exécution détaillée](exemples/execution-budget/execution-detaillee-2026-11.csv),
  407 lignes), se lit entier en trois appels. Le collègue lit les lignes 1 à 181, puis 182 à 348, puis 349 à 408.
  La ligne 1 contient les en-têtes (#651). Le même export converti en classeur est coupé plus tôt, après 61 lignes (#658).
  Les deux classeurs au chapitre se lisent entiers, en un appel (#653).
  Un export en Windows-1252 garde ses accents : la lecture le convertit, et le collègue IA en est
  averti (#654). Un CSV annoncé comme `application/vnd.ms-excel` est lu comme un texte ;
  un vrai classeur `.xls` reste refusé, même renommé en `.csv`. Le type que OneDrive et SharePoint
  donnent vraiment à un CSV n'a pas été relevé sur un vrai compte. Le dépôt sur l'ordinateur
  conserve les octets du fichier.
- **Le poste de destination.** Sur une instance à plusieurs personnes, le dépôt demande
  l'ordinateur de la personne. Un ordinateur partagé ou un siège réservé au collègue IA est refusé.
- **Le cloisonnement entre services** (#575) : les données budgétaires d'un service ne doivent pas
  être lues pour un autre. Gardez les deux fichiers dans votre OneDrive, pas dans un espace commun.
