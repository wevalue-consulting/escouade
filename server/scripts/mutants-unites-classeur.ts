// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des unités d'un classeur (#2200) : ce que le format d'une cellule écrit autour de son nombre
 * (section selon le signe ou la condition, diviseur jamais tu, monnaie dite une fois), d'où vient ce
 * format en OpenDocument, et l'en-tête d'une feuille.
 *
 *   bun server/scripts/mutants-unites-classeur.ts         # depuis la racine
 *   bun server/scripts/mutants-unites-classeur.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const SUITE = "server/tests/unites-classeur.test.ts";
const UNITES = "server/src/documents/unites-classeur.ts";
const LECTEUR = "server/src/documents/office-markdown.ts";

const mutant = (
  group: string,
  name: string,
  file: string,
  from: string,
  to: string,
): Mutant => ({
  name: `${group} : ${name}`,
  group,
  file,
  from,
  to,
  suites: [SUITE],
});

const MUTANTS: Mutant[] = [
  mutant(
    "format",
    "l'unité d'un format qui divise se colle au nombre enregistré",
    UNITES,
    "  if (unit.divisor !== 1) {\n    const scale",
    "  if (unit.divisor === 0) {\n    const scale",
  ),
  mutant(
    "format",
    "les virgules finales ne divisent pas",
    UNITES,
    "  divisor *= 1_000 ** commas;\n  if (!shown)",
    "  if (!shown)",
  ),
  mutant(
    "format",
    "une virgule avant le point ne divise pas",
    UNITES,
    'if (token === ".") {\n      divisor *= 1_000 ** commas;',
    'if (token === ".") {',
  ),
  mutant(
    "format",
    "un nombre négatif prend l'unité des positifs",
    UNITES,
    "if (negative) negative.holds = (value) => value < 0;",
    "if (negative) negative.holds = () => false;",
  ),
  mutant(
    "format",
    "zéro prend l'unité des positifs",
    UNITES,
    "if (zero) zero.holds = (value) => value === 0;",
    "if (zero) zero.holds = () => false;",
  ),
  mutant(
    "format",
    "la condition écrite est ignorée",
    UNITES,
    "else holds = numberCondition(inner) ?? holds;",
    "",
  ),
  mutant(
    "format",
    "un mot affiché à la place du nombre lui sert d'unité",
    UNITES,
    "  if (!shown) return { holds, unit: null };\n",
    "",
  ),
  mutant(
    "format",
    "ce qui sépare deux groupes de chiffres sert d'unité",
    UNITES,
    '      shown = true;\n      after = "";',
    "      shown = true;",
  ),
  mutant(
    "format",
    "une parenthèse seule sert d'unité",
    UNITES,
    '  if (!SAYS_SOMETHING.test(text)) return "";\n',
    "",
  ),
  mutant(
    "format",
    "un format sans borne de longueur",
    UNITES,
    "  if (code.length > MAX_CODE) return null;\n",
    "",
  ),
  mutant(
    "en-tête",
    "une police se lit comme du texte",
    UNITES,
    '&"[^"]*"|',
    "",
  ),
  mutant(
    "en-tête",
    "un numéro de page seul se dit",
    UNITES,
    ".filter((part) => !ONLY_PAGE.test(part))",
    "",
  ),
  mutant(
    "Excel",
    "l'unité est tue",
    LECTEUR,
    "unitFor(this.units[cell.style], Number(number))",
    "null",
  ),
  mutant(
    "Excel",
    "l'en-tête de la feuille est tu",
    LECTEUR,
    "    output.pageMentions(...xlsxPageMentions(bytes));\n",
    "",
  ),
  mutant(
    "OpenDocument",
    "le style de la colonne est ignoré",
    LECTEUR,
    "style ?? this.rowStyle ?? this.columnStyle(column)",
    "style ?? this.rowStyle",
  ),
  mutant(
    "OpenDocument",
    "le style de la ligne est ignoré",
    LECTEUR,
    "style ?? this.rowStyle ?? this.columnStyle(column)",
    "style ?? this.columnStyle(column)",
  ),
  mutant(
    "OpenDocument",
    "le format du style parent est ignoré",
    LECTEUR,
    'style = formats.cells.get(style.parent ?? "");',
    "style = undefined;",
  ),
  mutant(
    "OpenDocument",
    "la condition d'un format est ignorée",
    LECTEUR,
    "return data && holds ? [{ holds, unit: unitOf(data) }] : [];",
    "return [];",
  ),
  mutant(
    "OpenDocument",
    "la monnaie se dit deux fois",
    LECTEUR,
    "written && currency && written.currencyOnly",
    "written && false",
  ),
  mutant(
    "OpenDocument",
    "« k€ » garde « EUR »",
    LECTEUR,
    "value !== null && said && currency",
    "value !== null && !said && currency",
  ),
  mutant(
    "OpenDocument",
    "l'en-tête d'une autre page se dit",
    LECTEUR,
    "const mention = mentions.get(name);",
    "const mention = [...mentions.values()].at(-1);",
  ),
  mutant(
    "OpenDocument",
    "un en-tête que la page ne montre pas se dit",
    LECTEUR,
    'if ((attributes["style:display"] ?? "").trim() === "false") skip = 1;\n        else into',
    "into",
  ),
  mutant(
    "Excel",
    "un en-tête gardé sans être imprimé se dit",
    LECTEUR,
    "        if (!printed) into = null;\n        else if",
    "        if",
  ),
  mutant(
    "Excel",
    "l'en-tête d'une vue personnalisée se dit",
    LECTEUR,
    '  if (start < buffer.lastIndexOf("customSheetViews>")) return ["", ""];\n',
    "",
  ),
  mutant(
    "format",
    "des chiffres du format se collent au nombre",
    UNITES,
    "return /^\\d/.test(after) || /\\d$/.test(before)",
    "return after === null",
  ),
  mutant(
    "OpenDocument",
    "un « % » se dit sans la multiplication par cent",
    LECTEUR,
    'data.percent ? data.after.replace(/%/g, "") : data.after',
    "data.after",
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
