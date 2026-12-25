// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des numéros automatiques et des exposants d'un document (#2198) : le compte d'une liste
 * (reprise, départ imposé, niveaux qui ne repartent pas, paragraphe vide), le numéro d'un titre, les
 * formats, et un exposant qui ne se colle plus au nombre, en Word, OpenDocument, Excel et PowerPoint.
 *
 *   bun server/scripts/mutants-numerotation.ts         # depuis la racine
 *   bun server/scripts/mutants-numerotation.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const SUITE = "server/tests/numerotation.test.ts";
const NUMEROS = "server/src/documents/numerotation.ts";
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
    "compte",
    "un niveau ne repart pas sous un nouvel article",
    NUMEROS,
    "if (after === undefined || level < after) this.values[deeper] = undefined;",
    "",
  ),
  mutant(
    "compte",
    "`w:lvlRestart` à 0 est ignoré",
    NUMEROS,
    "after === undefined || level < after",
    "true",
  ),
  mutant(
    "compte",
    "`w:isLgl` est ignoré",
    NUMEROS,
    'own.decimal ? "decimal" : cited.format',
    "cited.format",
  ),
  mutant(
    "compte",
    "un modèle cite un niveau du dessous",
    NUMEROS,
    "part > level ? undefined : levels.get(part)",
    "levels.get(part)",
  ),
  mutant(
    "compte",
    "un numéro sans borne de longueur",
    NUMEROS,
    "label.slice(0, MAX_LABEL)",
    "label",
  ),
  mutant(
    "formats",
    "« aa » s'écrit « a »",
    NUMEROS,
    "Math.ceil(value / 26)",
    "1",
  ),
  mutant(
    "exposant",
    "« 6 » en exposant se colle au nombre",
    NUMEROS,
    "  if (!script) return text;\n",
    "  return text;\n",
  ),
  mutant(
    "exposant",
    "« 1er » se lit « 1^(er) »",
    NUMEROS,
    '  if (core !== "n" && ',
    '  if (core === "" && ',
  ),
  mutant(
    "Word",
    "une liste repart à chaque paragraphe",
    LECTEUR,
    "      restarted.add(key);\n",
    "",
  ),
  mutant(
    "Word",
    "le départ imposé est ignoré",
    LECTEUR,
    "restarted.has(key) ? undefined : restarts.get(level)",
    "undefined",
  ),
  mutant(
    "Word",
    "deux listes d'une même définition ont chacune leur compte",
    LECTEUR,
    "      let counter = counters.get(id);\n      if (!counter) {\n        counter = new ListCounters();\n        counters.set(id, counter);",
    "      let counter = counters.get(numId);\n      if (!counter) {\n        counter = new ListCounters();\n        counters.set(numId, counter);",
  ),
  mutant(
    "Word",
    "le renvoi à un style de liste n'est pas suivi",
    LECTEUR,
    'this.byStyle.get(own.uses ?? "")',
    "this.byStyle.get(numId)",
  ),
  mutant(
    "Word",
    "un titre perd son numéro",
    LECTEUR,
    "const label = this.numberOf(numId, level);\n    if (paragraph.heading > 0) paragraph.label = label;",
    "const label = this.numberOf(numId, level);\n    if (paragraph.heading > 0) return;",
  ),
  mutant(
    "Word",
    "le niveau d'un style de titre est ignoré",
    LECTEUR,
    "      this.numbering.levelOf(numId, fromStyle.styles) ??\n",
    "",
  ),
  mutant(
    "Word",
    "l'exposant d'un style est ignoré",
    LECTEUR,
    "if (style?.script !== undefined) return style.script ?? undefined;",
    "",
  ),
  mutant(
    "OpenDocument",
    "une liste continuée repart",
    LECTEUR,
    '        : attributes["text:continue-numbering"] === "true"\n          ? this.listCounters.get(style)\n          : undefined',
    "        : undefined",
  ),
  mutant(
    "OpenDocument",
    "une liste reprise par son identifiant repart",
    LECTEUR,
    "    if (id !== undefined) this.listCounters",
    "    if (id === undefined) this.listCounters",
  ),
  mutant(
    "OpenDocument",
    "le départ d'un élément est ignoré",
    LECTEUR,
    'list.restart = intAttribute(attributes["text:start-value"]);',
    "list.restart = undefined;",
  ),
  mutant(
    "OpenDocument",
    "le style propre à un élément est ignoré",
    LECTEUR,
    "this.styles.list.get(list.itemStyle ?? list.style)",
    "this.styles.list.get(list.style)",
  ),
  mutant(
    "OpenDocument",
    "un titre dont le style lève le numéro en porte un",
    LECTEUR,
    'if (listName === "" || ',
    "if (",
  ),
  mutant(
    "OpenDocument",
    "les titres perdent la numérotation des chapitres",
    LECTEUR,
    "        list = styles.outline;\n        return;\n",
    "        list = new Map();\n        return;\n",
  ),
  mutant(
    "Excel",
    "l'exposant d'un passage déborde sur le suivant",
    LECTEUR,
    '      else if (name === "x:r") script = null;\n',
    "",
  ),
  mutant(
    "Excel",
    "une suite `_xHHHH_` se lit comme un exposant",
    LECTEUR,
    'text.includes("_x") ? text : ',
    "",
  ),
  mutant(
    "PowerPoint",
    "le compte ne repart pas à une autre liste",
    LECTEUR,
    "last?.key === key ? last.value + 1 : number.start",
    "last ? last.value + 1 : number.start",
  ),
  mutant(
    "PowerPoint",
    "un paragraphe vide compte",
    LECTEUR,
    '    if (paragraph.text.trim() === "") return null;\n    const { level, bullet',
    "    const { level, bullet",
  ),
  mutant(
    "PowerPoint",
    "une autre zone de texte continue le compte",
    LECTEUR,
    "        this.numbers = [];\n",
    "",
  ),
  mutant(
    "PowerPoint",
    "l'exposant d'un saut de ligne ou d'un champ déborde sur la suite",
    LECTEUR,
    '      case "a:r":\n      case "a:br":\n      case "a:fld":\n',
    '      case "a:r":\n',
  ),
  mutant(
    "Word",
    "un style qui ne redéfinit que son niveau le perd",
    LECTEUR,
    "    ilvl ??= style.ilvl;\n",
    "    ilvl = style.ilvl;\n",
  ),
  mutant(
    "OpenDocument",
    "le texte d'une note hérite de l'exposant de son appel",
    LECTEUR,
    "        this.scripts.push(null);\n",
    "        this.scripts.push(this.scripts.at(-1));\n",
  ),
  mutant(
    "OpenDocument",
    "la date d'un commentaire hérite de l'exposant qui le porte",
    LECTEUR,
    "    const text = this.annotation?.field\n      ? raw\n      : ",
    "    const text = ",
  ),
  mutant(
    "OpenDocument",
    "un passage remis à la ligne de base hérite de l'exposant qui le porte",
    LECTEUR,
    "  return own === undefined ? outer : own;\n",
    "  return own ?? outer;\n",
  ),
  mutant(
    "compte",
    "un niveau sans numéro laisse son point",
    NUMEROS,
    'silent ? part.replace(/^[./-]/, "") : part',
    "part",
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
