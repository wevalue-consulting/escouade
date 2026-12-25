// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2200) : ce qu'un classeur montre à côté d'un nombre, et qui n'est pas dans la cellule.
 *
 * « 1 234,50 k€ » est souvent une cellule qui contient 1234,5, au format `#,##0.00" k€"`. Lue
 * « 1234.5 », elle perdait son unité, et un montant pouvait se tromper d'un facteur mille. De même
 * l'en-tête d'une feuille (« Montants en milliers d'euros »), rangé hors des cellules.
 *
 * Le nombre lu reste celui que le classeur enregistre. Un format qui divise ce qu'il montre (`#,##0,`)
 * est dit comme tel : écrire l'unité contre le nombre enregistré le multiplierait par mille.
 */

/** Ce qu'un format écrit autour du nombre : ce qui le précède, ce qui le suit, et son diviseur. */
export type NumberUnit = {
  before: string;
  after: string;
  /** Rien d'autre qu'un symbole de monnaie, que la cellule dit parfois déjà elle-même (OpenDocument). */
  currencyOnly?: boolean;
  /** 1 000 pour un format en milliers, 1 000 000 en millions ; 1 sinon. */
  divisor: number;
};

/** La partie d'un format qui vaut pour un nombre, sous sa condition. */
type Section = { holds: ((value: number) => boolean) | null } & (
  | { unit: NumberUnit }
  | { unit: null }
);

export type NumberFormat = readonly Section[];

const MAX_UNIT = 40;
/** Un format plus long n'est pas lu : Excel s'arrête à 255 caractères. */
const MAX_CODE = 1_000;

/** Un mot, un chiffre, une monnaie, une unité ou une comparaison ; ni un tiret, ni une parenthèse seuls. */
const SAYS_SOMETHING = /[\p{L}\p{Sc}\d%‰°№<>≈≤≥±]/u;

/** Le texte d'un format, sur une ligne, sans les signes et parenthèses des nombres négatifs. */
export function unitText(written: string): string {
  // Borné d'abord : les remplacements qui suivent relisent le texte à chaque espace.
  const text = written.slice(0, 5 * MAX_UNIT);
  if (!SAYS_SOMETHING.test(text)) return "";
  const said = text
    .replace(/[\p{Cc}\p{Cf}\s\u00a0\u202f]+/gu, " ")
    .replace(/^[\s()+-]+|[\s(+-]+$/g, "")
    .replace(/^([^(]*)\)$/, "$1")
    .trim();
  return said.length > MAX_UNIT ? `${said.slice(0, MAX_UNIT)}…` : said;
}

const COMPARISONS: Readonly<
  Record<string, (value: number, bound: number) => boolean>
> = {
  ">=": (value, bound) => value >= bound,
  "<=": (value, bound) => value <= bound,
  "<>": (value, bound) => value !== bound,
  "!=": (value, bound) => value !== bound,
  ">": (value, bound) => value > bound,
  "<": (value, bound) => value < bound,
  "=": (value, bound) => value === bound,
};

/** Une condition : `>=1000` (Excel), `value()>=1000` (OpenDocument). */
export function numberCondition(
  text: string,
): ((value: number) => boolean) | null {
  const match =
    /^\s*(?:value\(\))?\s*(>=|<=|<>|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*$/.exec(
      text,
    );
  const compare = match && COMPARISONS[match[1]];
  if (!compare) return null;
  const bound = Number(match[2]);
  return (value) => compare(value, bound);
}

/** Les parties d'un format, séparées par des `;` hors des guillemets. */
function sectionsOf(code: string): string[] {
  return (code.match(/(?:"[^"]*"|\\.|\[[^\]]*\]|[^;"\\[])+|;/g) ?? []).reduce<
    string[]
  >(
    (sections, piece) => {
      if (piece === ";") sections.push("");
      else sections[sections.length - 1] += piece;
      return sections;
    },
    [""],
  );
}

/** Une partie de format : `#,##0.00" k€"`. Sans chiffre à montrer, elle n'a pas d'unité. */
function readSection(code: string): Section {
  let holds: Section["holds"] = null;
  let before = "";
  let after = "";
  let shown = false;
  let commas = 0;
  let divisor = 1;
  const say = (text: string) => {
    if (shown) after += text;
    else before += text;
  };
  const tokens =
    code.match(
      /"[^"]*"|\\.|_.|\*.|\[[^\]]*\]|General|Standard|E[+-]|\/\d+|[0#?]|[\s\S]/gi,
    ) ?? [];
  for (const token of tokens) {
    // `/8` : le dénominateur imposé d'une fraction.
    if (/^(?:[0#?]|\/\d+|General|Standard)$/i.test(token)) {
      // Un nouveau chiffre : ce qui était écrit entre deux chiffres n'est pas une unité.
      shown = true;
      after = "";
      commas = 0;
      continue;
    }
    if (token === ",") {
      if (shown) commas++;
      continue;
    }
    if (token === ".") {
      divisor *= 1_000 ** commas;
      commas = 0;
      continue;
    }
    if (commas > 0) {
      divisor *= 1_000 ** commas;
      commas = 0;
    }
    if (token.startsWith('"')) say(token.slice(1, -1));
    else if (token.startsWith("\\")) say(token.slice(1));
    else if (/^(?:_|\*)/.test(token)) say(" ");
    else if (token.startsWith("[")) {
      const inner = token.slice(1, -1);
      if (inner.startsWith("$")) say(inner.slice(1).split("-")[0]);
      else holds = numberCondition(inner) ?? holds;
    } else if (!/^E[+-]$/i.test(token)) say(token);
  }
  divisor *= 1_000 ** commas;
  if (!shown) return { holds, unit: null };
  return {
    holds,
    unit: {
      before: unitText(before),
      after: unitText(after),
      divisor: divisor <= 1e12 ? divisor : 1,
    },
  };
}

/** Un format de nombre d'Excel, ou null s'il n'ajoute rien à un nombre. */
export function excelNumberFormat(code: string): NumberFormat | null {
  if (code.length > MAX_CODE) return null;
  const sections = sectionsOf(code).slice(0, 3).map(readSection);
  if (!sections.some(({ holds }) => holds)) {
    // Sans condition écrite : les positifs (et zéro), les négatifs, puis zéro.
    const [first, negative, zero] = sections;
    if (zero) zero.holds = (value) => value === 0;
    if (negative) negative.holds = (value) => value < 0;
    if (first && negative)
      sections.splice(0, 3, ...(zero ? [zero] : []), negative, first);
  }
  return adds(sections) ? sections : null;
}

/** Un format qui n'écrit rien et ne divise rien ne se garde pas. */
export const adds = (format: NumberFormat): boolean =>
  format.some(
    ({ unit }) =>
      unit !== null &&
      (unit.before !== "" || unit.after !== "" || unit.divisor !== 1),
  );

/** Ce que le format écrit autour de ce nombre-là. La première partie dont la condition tient. */
export function unitFor(
  format: NumberFormat | null | undefined,
  value: number,
): NumberUnit | null {
  if (!format || !Number.isFinite(value)) return null;
  return (
    format.find(({ holds }) => holds === null || holds(value))?.unit ?? null
  );
}

/**
 * Le nombre enregistré, avec ce que le classeur montre autour : « 1234.5 k€ », « Lot 5 », ou
 * « 1234500 (affiché en milliers : « k€ ») » pour un format qui divise.
 */
export function withUnit(
  number: string,
  unit: NumberUnit | null,
  percent = false,
): string {
  if (!unit) return number;
  const before = unit.before;
  const after = percent
    ? unit.after.replace(/%/g, "").trim()
    : unit.after.trim();
  if (unit.divisor !== 1) {
    const scale =
      unit.divisor === 1_000
        ? "en milliers"
        : unit.divisor === 1_000_000
          ? "en millions"
          : unit.divisor === 1_000_000_000
            ? "en milliards"
            : `divisé par ${unit.divisor}`;
    const said = [before, after].filter((text) => text !== "").join(" … ");
    return `${number} (affiché ${scale}${said === "" ? "" : ` : « ${said} »`})`;
  }
  const said = [before, number, after].filter((text) => text !== "").join(" ");
  // Des chiffres écrits par le format (`0" 000 €"`) se liraient comme ceux du nombre.
  return /^\d/.test(after) || /\d$/.test(before)
    ? `${number} (affiché « ${[before, "…", after].filter((text) => text !== "").join(" ")} »)`
    : said;
}

/** Ce qui reste d'une mention de page, une fois ses numéros ôtés : « Page  sur  ». */
const ONLY_PAGE = /^(?:[\s/|.,:–—-]|pages?|sur|de|of|p\.)*$/i;

/** Un en-tête ou un pied de page, sur une ligne ; vide s'il ne dit que le numéro de page. */
export function pageMention(parts: readonly string[]): string {
  const said = parts
    .map((part) => part.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim())
    .filter((part) => !ONLY_PAGE.test(part));
  return [...new Set(said)].join(" | ").slice(0, 500);
}

/**
 * Les trois parties (gauche, centre, droite) d'un en-tête d'Excel, sans ses codes : police, taille,
 * couleur, page, date, nom de la feuille ou du fichier. `&&` est un « & ».
 */
export function excelPageParts(code: string): string[] {
  const parts: Record<string, string> = { L: "", C: "", R: "" };
  let at = "C";
  const tokens =
    code
      .slice(0, 5_000)
      .match(
        /&&|&"[^"]*"|&K(?:[0-9A-F]{6}|\d\d[+-]\d{3})|&[PN][+-]\d+|&\d+|&[A-Z]|[^&]+|&/gi,
      ) ?? [];
  for (const token of tokens) {
    if (token === "&&") parts[at] += "&";
    else if (/^&[LCR]$/i.test(token)) at = token[1].toUpperCase();
    // Un « & » seul, que le fichier aurait dû doubler, se lit tel quel.
    else if (token === "&" || !token.startsWith("&")) parts[at] += token;
  }
  return [parts.L, parts.C, parts.R];
}
