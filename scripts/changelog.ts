// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/**
 * Le journal des versions, une entrée par fichier (#216).
 *
 * Chaque PR écrit son entrée dans `changelog.d/<issue>.md` au lieu de l'ajouter à `CHANGELOG.md` :
 * deux PR n'écrivent plus le même fichier, et la fusion de l'une ne force plus le rebase de l'autre.
 * Avant un tag, la session de pilotage lance ce script depuis la racine du dépôt :
 *
 *   bun scripts/changelog.ts             assemble les entrées dans `CHANGELOG.md`, puis les retire
 *   bun scripts/changelog.ts --verifier  vérifie sans rien écrire (c'est ce que lance la suite)
 *   bun scripts/changelog.ts --sceller   accepte la section telle qu'elle est, après une correction
 *                                        voulue à la main, et en réécrit l'empreinte
 *
 * Les entrées vont à la fin de la section `## Escouade`, par numéro d'issue croissant. La section
 * finit par une empreinte (un commentaire HTML, invisible à la lecture) que seul ce script écrit :
 * une PR qui ajoute une ligne à la main dans la section la rend fausse, et `--verifier` le dit.
 *
 * Tout est vérifié avant d'écrire : un fichier mal formé fait tout refuser, sans rien changer. Le
 * script est idempotent : relancé sans nouvelle entrée, il ne change rien ; une entrée déjà présente
 * mot pour mot dans la section n'est pas ajoutée une deuxième fois, son fichier est seulement retiré.
 */

export const DOSSIER = "changelog.d";
export const JOURNAL = "CHANGELOG.md";
export const SECTION = "## Escouade";
const EMPREINTE =
  /^<!-- changelog\.d : empreinte de la section, écrite par scripts\/changelog\.ts\. sha256:([0-9a-f]{64}) -->$/;
const ligneEmpreinte = (hash: string) =>
  `<!-- changelog.d : empreinte de la section, écrite par scripts/changelog.ts. sha256:${hash} -->`;

export type Entree = { issue: number; fichier: string; texte: string };

class Refus extends Error {}

/** Le texte d'un fichier d'entrée, sans en-tête de licence, ou la raison de le refuser. */
export function lireEntree(fichier: string, contenu: string): Entree {
  const nom = /^([1-9]\d*)\.md$/.exec(fichier);
  if (!nom) {
    throw new Refus(
      `${DOSSIER}/${fichier} : nom attendu « <numéro d'issue>.md », par exemple 216.md.`,
    );
  }
  const issue = Number(nom[1]);
  const lignes = contenu.replace(/\r\n?/g, "\n").split("\n");
  // L'en-tête SPDX en commentaire HTML, et les lignes vides qui l'entourent, ne vont pas au journal.
  while (
    lignes.length > 0 &&
    (lignes[0].trim() === "" || /^<!--.*-->$/.test(lignes[0].trim()))
  ) {
    lignes.shift();
  }
  while (lignes.length > 0 && lignes[lignes.length - 1].trim() === "") {
    lignes.pop();
  }
  const ou = `${DOSSIER}/${fichier}`;
  if (lignes.length === 0) throw new Refus(`${ou} : le fichier est vide.`);
  if (!lignes[0].startsWith("- ")) {
    throw new Refus(
      `${ou} : l'entrée commence par « - », comme un point de la liste de ${JOURNAL}.`,
    );
  }
  for (const [rang, ligne] of lignes.entries()) {
    if (rang > 0 && ligne.trim() === "") {
      throw new Refus(
        `${ou}, ligne ${rang + 1} : pas de ligne vide dans une entrée, elle couperait la liste.`,
      );
    }
    if (rang > 0 && !ligne.startsWith("  ")) {
      throw new Refus(
        `${ou}, ligne ${rang + 1} : la suite de l'entrée est indentée de deux espaces.`,
      );
    }
    if (ligne.includes("<!--")) {
      throw new Refus(
        `${ou}, ligne ${rang + 1} : pas de commentaire HTML dans le texte de l'entrée.`,
      );
    }
    if (/\s$/.test(ligne)) {
      throw new Refus(`${ou}, ligne ${rang + 1} : espace en fin de ligne.`);
    }
  }
  if (!new RegExp(`#${issue}(?!\\d)`).test(lignes.join("\n"))) {
    throw new Refus(
      `${ou} : l'entrée cite son issue, « (#${issue}) », comme les autres entrées du journal.`,
    );
  }
  return { issue, fichier, texte: lignes.join("\n") };
}

/** Les entrées de `changelog.d/`, par numéro d'issue croissant. */
export function lireEntrees(racine: string): Entree[] {
  const dossier = join(racine, DOSSIER);
  if (!existsSync(dossier)) return [];
  const entrees: Entree[] = [];
  for (const fichier of readdirSync(dossier).sort()) {
    if (fichier === "README.md" || fichier.startsWith(".")) continue;
    if (!statSync(join(dossier, fichier)).isFile()) {
      throw new Refus(
        `${DOSSIER}/${fichier} : un dossier n'a rien à faire ici, seulement des fichiers <issue>.md.`,
      );
    }
    entrees.push(
      lireEntree(fichier, readFileSync(join(dossier, fichier), "utf8")),
    );
  }
  return entrees.sort((a, b) => a.issue - b.issue);
}

type Decoupe = {
  avant: string[];
  corps: string[];
  empreinte: string | undefined;
  apres: string[];
};

/** `CHANGELOG.md` en trois morceaux : jusqu'au titre de la section, la section, la suite. */
function decouper(journal: string): Decoupe {
  const lignes = journal.split("\n");
  const debut = lignes.indexOf(SECTION);
  if (debut === -1) {
    throw new Refus(`${JOURNAL} : la section « ${SECTION} » est introuvable.`);
  }
  let fin = lignes.findIndex(
    (ligne, rang) => rang > debut && ligne.startsWith("## "),
  );
  if (fin === -1) fin = lignes.length;
  const corps = lignes.slice(debut + 1, fin);
  while (corps.length > 0 && corps[corps.length - 1].trim() === "") corps.pop();
  let empreinte: string | undefined;
  const derniere = corps[corps.length - 1];
  const lue = derniere === undefined ? null : EMPREINTE.exec(derniere);
  if (lue) {
    empreinte = lue[1];
    corps.pop();
    while (corps.length > 0 && corps[corps.length - 1].trim() === "")
      corps.pop();
  }
  if (corps.some((ligne) => EMPREINTE.test(ligne))) {
    throw new Refus(
      `${JOURNAL} : l'empreinte de la section n'est plus sa dernière ligne. Une entrée a été écrite après elle, à la main : déplacez-la dans ${DOSSIER}/<issue>.md.`,
    );
  }
  return {
    avant: lignes.slice(0, debut + 1),
    corps,
    empreinte,
    apres: lignes.slice(fin),
  };
}

/**
 * Les points de liste de la section, un par entrée : une ligne `- `, et les lignes indentées qui la
 * suivent. Les fins de ligne blanches sont retirées, comme `lireEntree` les refuse dans une entrée.
 */
function blocs(corps: string[]): string[] {
  const trouves: string[][] = [];
  for (const ligne of corps.map((l) => l.trimEnd())) {
    if (ligne.startsWith("- ")) trouves.push([ligne]);
    else if (ligne.startsWith("  ") && trouves.length > 0)
      trouves[trouves.length - 1].push(ligne);
    else if (trouves.length > 0 && trouves[trouves.length - 1].length > 0)
      trouves.push([]);
  }
  return trouves.filter((b) => b.length > 0).map((b) => b.join("\n"));
}

const hacher = (corps: string[]) =>
  createHash("sha256").update(corps.join("\n")).digest("hex");

function recomposer(d: Decoupe, corps: string[]): string {
  const section = [...corps, "", ligneEmpreinte(hacher(corps))];
  return [
    ...d.avant,
    ...section,
    ...(d.apres.length > 0 ? ["", ...d.apres] : [""]),
  ].join("\n");
}

function verifierEmpreinte(d: Decoupe) {
  if (d.empreinte === undefined) {
    throw new Refus(
      `${JOURNAL} : la section « ${SECTION} » n'a pas d'empreinte. Voir ${DOSSIER}/README.md, réservé à la session qui prépare un tag.`,
    );
  }
  if (d.empreinte !== hacher(d.corps)) {
    throw new Refus(
      `${JOURNAL} : la section « ${SECTION} » a été modifiée à la main. Une entrée nouvelle va dans ${DOSSIER}/<issue>.md, pas dans ${JOURNAL} : déplacez votre entrée dans ${DOSSIER}/<issue>.md et retirez-la de ${JOURNAL}. Ne rescellez pas la section pour faire passer la suite : seule une correction voulue d'une entrée déjà publiée se scelle, comme le dit ${DOSSIER}/README.md.`,
    );
  }
}

export function executer(
  racine: string,
  mode: "assembler" | "verifier" | "sceller",
): string {
  const chemin = join(racine, JOURNAL);
  if (!existsSync(chemin)) {
    throw new Refus(
      `${JOURNAL} introuvable dans ${racine} : lancez le script depuis la racine du dépôt.`,
    );
  }
  const journal = readFileSync(chemin, "utf8");
  const d = decouper(journal);

  if (mode === "sceller") {
    const nouveau = recomposer(d, d.corps);
    if (nouveau !== journal) writeFileSync(chemin, nouveau);
    return `${JOURNAL} : empreinte de la section écrite.`;
  }

  const entrees = lireEntrees(racine);
  verifierEmpreinte(d);
  if (mode === "verifier") {
    return `${JOURNAL} : section intacte ; ${entrees.length} entrée(s) prête(s) dans ${DOSSIER}/.`;
  }
  if (entrees.length === 0) {
    return `Rien à assembler : ${DOSSIER}/ ne contient aucune entrée.`;
  }

  const presentes = new Set(blocs(d.corps));
  const nouvelles = entrees.filter((e) => !presentes.has(e.texte));
  const corps = [...d.corps, ...nouvelles.flatMap((e) => e.texte.split("\n"))];
  const nouveau = recomposer(d, corps);
  if (nouveau !== journal) writeFileSync(chemin, nouveau);
  for (const e of entrees) rmSync(join(racine, DOSSIER, e.fichier));
  const dejaLa = entrees.length - nouvelles.length;
  return `${JOURNAL} : ${nouvelles.length} entrée(s) ajoutée(s) (${nouvelles.map((e) => `#${e.issue}`).join(", ") || "aucune"})${dejaLa > 0 ? `, ${dejaLa} déjà présente(s)` : ""} ; fichiers retirés de ${DOSSIER}/.`;
}

if (import.meta.main) {
  const options = process.argv.slice(2);
  const inconnues = options.filter(
    (o) => o !== "--verifier" && o !== "--sceller",
  );
  if (inconnues.length > 0 || options.length > 1) {
    console.error(
      "Usage : bun scripts/changelog.ts [--verifier | --sceller], depuis la racine du dépôt.",
    );
    process.exit(2);
  }
  const mode =
    options[0] === "--verifier"
      ? "verifier"
      : options[0] === "--sceller"
        ? "sceller"
        : "assembler";
  try {
    console.log(executer(process.cwd(), mode));
  } catch (erreur) {
    if (!(erreur instanceof Refus)) throw erreur;
    console.error(erreur.message);
    process.exit(1);
  }
}
