// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2198) : les numéros automatiques d'une liste ou d'un titre, et les exposants.
 *
 * Un document n'écrit pas « Article 2 » ni « 2.1 » : il écrit une règle, et le logiciel compte. Lus
 * « 1. », « 1. », « 1. », les articles d'un arrêté perdaient leur numéro, et un renvoi à « l'article
 * 2.1 a) » ne menait à rien. Ce module compte comme le logiciel, pour Word, OpenDocument et
 * PowerPoint ; les lecteurs (`office-markdown.ts`) lui donnent la règle, lue dans leur format.
 *
 * Un modèle de numéro vient du fichier : il est mis sur une ligne et borné.
 */

/** Un niveau de liste. `format` est nommé comme dans Word (`w:numFmt`) ; `bullet` : une puce. */
export type NumberLevel = {
  format: string;
  /** Le modèle : du texte, et le rang (0 pour le premier) des niveaux dont le numéro s'y écrit. */
  parts: readonly (string | number)[];
  start: number;
  /**
   * Word (`w:lvlRestart`) : 0, le compte ne repart jamais ; n, il repart après un niveau de rang
   * inférieur à n. Absent : après tout niveau supérieur.
   */
  restart?: number;
  /** Word (`w:isLgl`) : tous les numéros du modèle s'écrivent en chiffres. */
  decimal?: boolean;
};

export type NumberLevels = ReadonlyMap<number, NumberLevel>;

/** Au-delà, un numéro s'écrit en chiffres : ni Word ni LibreOffice n'en montrent d'aussi longs. */
const MAX_ROMAN = 3_999;
const MAX_LETTERS = 26 * 5;
const MAX_LABEL = 80;
/** Un modèle est relu à chaque paragraphe : plus long, il occuperait la lecture. */
export const MAX_MODEL = 200;

const ROMAN: readonly (readonly [number, string])[] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

function roman(value: number): string {
  let left = value;
  let text = "";
  for (const [size, sign] of ROMAN)
    while (left >= size) {
      text += sign;
      left -= size;
    }
  return text;
}

/** Après « z » : « aa », « bb », comme Word et LibreOffice. */
const letters = (value: number): string =>
  String.fromCharCode(65 + ((value - 1) % 26)).repeat(Math.ceil(value / 26));

/** Un numéro dans son format. Un format propre à une langue (« premier ») s'écrit en chiffres. */
export function formatNumber(value: number, format: string): string {
  switch (format) {
    case "none":
    case "bullet":
      return "";
    case "decimalZero":
      return String(value).padStart(2, "0");
    case "upperRoman":
    case "lowerRoman": {
      if (value < 1 || value > MAX_ROMAN) return String(value);
      const text = roman(value);
      return format === "upperRoman" ? text : text.toLowerCase();
    }
    case "upperLetter":
    case "lowerLetter": {
      if (value < 1 || value > MAX_LETTERS) return String(value);
      const text = letters(value);
      return format === "upperLetter" ? text : text.toLowerCase();
    }
    default:
      return String(value);
  }
}

/** Le modèle d'un niveau de Word : « %1.%2 » cite les niveaux 1 et 2. */
export function wordNumberParts(text: string): (string | number)[] {
  return text
    .slice(0, MAX_MODEL)
    .split(/(%[1-9])/)
    .filter((part) => part !== "")
    .map((part) => (/^%[1-9]$/.test(part) ? Number(part[1]) - 1 : part));
}

/** Le compte d'une liste : un numéro par niveau. */
export class ListCounters {
  private readonly values: (number | undefined)[] = [];

  /**
   * Le numéro du paragraphe suivant de ce niveau, tel que le logiciel l'affiche, ou null pour une puce
   * ou un niveau sans numéro. `restart` : le numéro que le document impose à ce paragraphe.
   */
  next(level: number, levels: NumberLevels, restart?: number): string | null {
    const own = levels.get(level);
    if (!own) return null;
    // Un niveau supérieur que rien n'a encore numéroté compte pour son premier numéro.
    for (let upper = 0; upper < level; upper++)
      this.values[upper] ??= levels.get(upper)?.start ?? 1;
    const before = this.values[level];
    this.values[level] =
      restart ?? (before === undefined ? own.start : before + 1);
    for (let deeper = level + 1; deeper < this.values.length; deeper++) {
      const after = levels.get(deeper)?.restart;
      if (after === undefined || level < after) this.values[deeper] = undefined;
    }
    if (own.format === "bullet") return null;
    // Un niveau cité sans numéro n'écrit rien, ni le point qui le suit : « 3.1 », et non « 3..1 ».
    let silent = false;
    const label = own.parts
      .map((part) => {
        if (typeof part === "string") {
          const text = silent && part.startsWith(".") ? part.slice(1) : part;
          silent = false;
          return text;
        }
        const cited = part > level ? undefined : levels.get(part);
        const number = cited
          ? formatNumber(
              this.values[part] ?? cited.start,
              own.decimal ? "decimal" : cited.format,
            )
          : "";
        silent = number === "";
        return number;
      })
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    return label === "" ? null : label.slice(0, MAX_LABEL);
  }
}

const RAISED = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ";
const LOWERED = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙ";
const PLAIN = "0123456789+-=()n";

export type Script = "super" | "sub";

/**
 * Un exposant ou un indice, distinct du texte qui le touche : « 10 » et « 6 » en exposant donnent
 * « 10⁶ », et non « 106 ». Des lettres seules restent telles quelles : « 1er », « Mme » et « n° » se
 * lisent sans marque. Ce que l'écriture en exposant ne sait pas rendre s'écrit « ^(1,5) ».
 */
export function scripted(text: string, script: Script | undefined): string {
  if (!script) return text;
  const core = text.trim();
  if (core !== "n" && !/\d/.test(core) && !/^[+\-−=()]+$/.test(core))
    return text;
  const signs = script === "super" ? RAISED : LOWERED;
  const written = Array.from(core.replace(/[−–]/g, "-"), (sign) => {
    const at = PLAIN.indexOf(sign);
    return at < 0 ? null : signs[at];
  });
  const marked = written.includes(null)
    ? `${script === "super" ? "^" : "_"}(${core})`
    : written.join("");
  return text.replace(core, () => marked);
}
