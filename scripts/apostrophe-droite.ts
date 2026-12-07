#!/usr/bin/env bun
// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#197, spec 11 question 4) : l'apostrophe droite (') dans le texte français de
 * l'interface, jamais l'apostrophe courbe (’). Tranché par le pilotage le 5 décembre 2026 : c'est
 * celle des maquettes et de 87 % des textes.
 *
 *   bun scripts/apostrophe-droite.ts              remplace, et dit combien et où
 *   bun scripts/apostrophe-droite.ts --verifier   n'écrit rien ; échoue s'il reste une apostrophe à remplacer
 *
 * Le script se relance après un rebase : une PR fusionnée entre-temps qui a ajouté une apostrophe
 * courbe côté français est reprise de la même façon. Il ne touche que des textes :
 *
 * - dans `app/src`, le texte français, celui que relève `app/tests/glossaire-cote-francais.test.ts` :
 *   le premier argument de `t(fr, en)`, les formes françaises de `plural()`, la branche française
 *   d'un `locale() === "en" ? … : …`. Toute apostrophe courbe y devient droite ; le côté anglais
 *   garde les siennes, mot pour mot celles d'origine ;
 * - dans les tests de l'application (`app/tests`, et les `*.test.ts(x)` de `app/src`), qui comparent
 *   ce texte français : une apostrophe d'élision française (« l’ », « d’ », « n’ », « qu’ »… devant
 *   une voyelle ou un h), dans une chaîne, un gabarit ou une expression régulière. « Bot’s » ou
 *   « don’t », de l'anglais, restent tels quels.
 *
 * Hors du script : les commentaires, le serveur et `shared/` (leurs messages vont au catalogue avec
 * #196), le registre d'audit (`shared/audit-words*.ts`, #189).
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

export const COURBE = "’";
export const DROITE = "'";

/** Une élision française : la lettre élidée, l'apostrophe, puis une voyelle ou un h. */
const ELISION =
  /(?<![\p{L}\p{N}])((?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quoiqu|presqu)’)(?=[aeiouyhàâäéèêëîïôöûùüœæ])/giu;

export type Mode = "interface" | "tests";

type Modification = { start: number; end: number; text: string; line: number };

function estAppel(node: ts.Node, nom: string): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === nom
  );
}

const LOCALE_A_GAUCHE = /^locale\(\)(===|!==|==|!=)["'](en|fr)["']$/;
const LOCALE_A_DROITE = /^["'](en|fr)["'](===|!==|==|!=)locale\(\)$/;

function anglaisSiVrai(
  condition: ts.Expression,
  arbre: ts.SourceFile,
): boolean | undefined {
  const text = condition.getText(arbre).replace(/\s+/g, "");
  const gauche = text.match(LOCALE_A_GAUCHE);
  const droite = text.match(LOCALE_A_DROITE);
  const operateur = gauche?.[1] ?? droite?.[2];
  const langue = gauche?.[2] ?? droite?.[1];
  if (!operateur || !langue) return undefined;
  return (langue === "en") === operateur.startsWith("=");
}

/** Les arguments français d'un appel à `t()` ou `plural()`, ou la branche française d'un choix de langue. */
function partiesFrancaises(
  node: ts.Node,
  arbre: ts.SourceFile,
): ts.Node[] | undefined {
  if (estAppel(node, "t")) return node.arguments.slice(0, 1);
  if (estAppel(node, "plural")) return node.arguments.slice(1, 3);
  if (ts.isConditionalExpression(node)) {
    const anglais = anglaisSiVrai(node.condition, arbre);
    if (anglais !== undefined)
      return [anglais ? node.whenFalse : node.whenTrue];
  }
  return undefined;
}

function estTexte(node: ts.Node): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node) ||
    ts.isRegularExpressionLiteral(node)
  );
}

/**
 * Le littéral tel qu'écrit dans la source, apostrophes remplacées selon le mode.
 *
 * Une chaîne entre apostrophes droites (`'l’arbre'`) ne peut pas en contenir une telle quelle :
 * l'apostrophe y est échappée (`'l\'arbre'`), ou, pour un attribut JSX, qui ne lit pas les
 * échappements, la chaîne passe entre guillemets (`"l'arbre"`).
 */
function remplacer(
  node: ts.Node,
  brut: string,
  mode: Mode,
): { text: string; nombre: number } {
  const entreApostrophes = ts.isStringLiteral(node) && brut.startsWith(DROITE);
  const attribut = entreApostrophes && ts.isJsxAttribute(node.parent);
  const droite = entreApostrophes && !attribut ? `\\${DROITE}` : DROITE;
  let nombre = 0;
  let text =
    mode === "interface"
      ? brut.replaceAll(COURBE, () => {
          nombre++;
          return droite;
        })
      : brut.replace(ELISION, (elision: string) => {
          nombre++;
          return elision.slice(0, -COURBE.length) + droite;
        });
  if (attribut && nombre > 0) text = `"${text.slice(1, -1)}"`;
  return { text, nombre };
}

/** Les modifications d'une source, dans l'ordre. */
function modifications(
  source: string,
  file: string,
  mode: Mode,
): Modification[] {
  const arbre = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: Modification[] = [];
  const noter = (node: ts.Node) => {
    const start = node.getStart(arbre);
    const brut = source.slice(start, node.end);
    if (!brut.includes(COURBE)) return;
    const { text, nombre } = remplacer(node, brut, mode);
    if (nombre === 0) return;
    const line = arbre.getLineAndCharacterOfPosition(start).line + 1;
    out.push({ start, end: node.end, text, line });
  };
  // Dans un texte français, un `t()` imbriqué ne compte que par son côté français.
  const dansLeFrancais = (node: ts.Node): void => {
    const francais = partiesFrancaises(node, arbre);
    if (francais) for (const partie of francais) dansLeFrancais(partie);
    else if (estTexte(node)) noter(node);
    else ts.forEachChild(node, dansLeFrancais);
  };
  const visiter = (node: ts.Node): void => {
    if (mode === "tests") {
      if (estTexte(node)) noter(node);
      else ts.forEachChild(node, visiter);
      return;
    }
    const francais = partiesFrancaises(node, arbre);
    if (!francais) {
      ts.forEachChild(node, visiter);
      return;
    }
    for (const partie of francais) dansLeFrancais(partie);
  };
  visiter(arbre);
  return out.sort((a, b) => a.start - b.start);
}

/** La source, apostrophes remplacées, et les lignes touchées. */
export function apostropheDroite(
  source: string,
  file: string,
  mode: Mode,
): { source: string; lignes: number[] } {
  const liste = modifications(source, file, mode);
  let resultat = source;
  for (const { start, end, text } of [...liste].reverse())
    resultat = resultat.slice(0, start) + text + resultat.slice(end);
  return { source: resultat, lignes: liste.map(({ line }) => line) };
}

const REPO = join(import.meta.dir, "..");

function* fichiers(dossier: string): Generator<string> {
  for (const name of readdirSync(dossier)) {
    const path = join(dossier, name);
    if (name === "node_modules") continue;
    if (statSync(path).isDirectory()) yield* fichiers(path);
    else if (/\.tsx?$/.test(name)) yield path;
  }
}

/** Chaque fichier que le script lit, avec son mode. */
export function fichiersDuDepot(racine = REPO): { path: string; mode: Mode }[] {
  const test = /\.test\.tsx?$/;
  return [
    ...[...fichiers(join(racine, "app", "src"))].map((path) => ({
      path,
      mode: test.test(path) ? ("tests" as const) : ("interface" as const),
    })),
    ...[...fichiers(join(racine, "app", "tests"))].map((path) => ({
      path,
      mode: "tests" as const,
    })),
  ];
}

/** Ce qui reste à remplacer dans le dépôt : un fichier et ses lignes, ou rien. */
export function aRemplacer(
  racine = REPO,
): { file: string; lignes: number[] }[] {
  return fichiersDuDepot(racine).flatMap(({ path, mode }) => {
    const { lignes } = apostropheDroite(readFileSync(path, "utf8"), path, mode);
    return lignes.length ? [{ file: relative(racine, path), lignes }] : [];
  });
}

if (import.meta.main) {
  const verifier = process.argv.includes("--verifier");
  let total = 0;
  const touches: string[] = [];
  for (const { path, mode } of fichiersDuDepot()) {
    const avant = readFileSync(path, "utf8");
    const { source, lignes } = apostropheDroite(avant, path, mode);
    if (!lignes.length) continue;
    total += lignes.length;
    touches.push(`${relative(REPO, path)} : ${lignes.join(", ")}`);
    if (!verifier) writeFileSync(path, source);
  }
  for (const ligne of touches) console.log(ligne);
  if (verifier) {
    if (total) {
      console.error(
        `${total} texte(s) avec une apostrophe courbe côté français. Lancez bun scripts/apostrophe-droite.ts.`,
      );
      process.exit(1);
    }
    console.log("Aucune apostrophe courbe côté français.");
  } else
    console.log(
      `${total} texte(s) passé(s) à l'apostrophe droite, dans ${touches.length} fichier(s).`,
    );
}
