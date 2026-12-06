// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#381) : de quoi comparer une règle à celle d'avant sur tout Unicode, comme le test de
 * `cleanText` (`pdf-text.test.ts`, #359).
 */

/** Le point de code `code`, demi-paires isolées comprises (U+D800 à U+DFFF, seules). */
export function point(code: number): string {
  return code >= 0xd800 && code <= 0xdfff
    ? String.fromCharCode(code)
    : String.fromCodePoint(code);
}

/** Des points croissants, réunis en plages de points consécutifs. */
export function enPlages(points: readonly number[]): [number, number][] {
  const plages: [number, number][] = [];
  for (const code of points) {
    const derniere = plages.at(-1);
    if (derniere && derniere[1] === code - 1) derniere[1] = code;
    else plages.push([code, code]);
  }
  return plages;
}

/**
 * Les points de U+0000 à U+10FFFF dont le résultat d'une règle diffère de celui d'une autre, dans
 * chacun des contextes donnés, réunis en plages.
 */
export function plagesQuiChangent(
  avant: (texte: string) => unknown,
  apres: (texte: string) => unknown,
  contextes: readonly ((x: string) => string)[],
): [number, number][] {
  const changent: number[] = [];
  for (let code = 0; code <= 0x10ffff; code++) {
    const x = point(code);
    if (contextes.some((f) => avant(f(x)) !== apres(f(x)))) changent.push(code);
  }
  return enPlages(changent);
}

/**
 * Les ignorables par défaut d'Unicode (`\p{Default_Ignorable_Code_Point}`) qui ne sont pas des
 * caractères de format (`\p{Cf}`) : ce qu'une règle qui ne retirait que `\p{Cf}` gardait. Les points
 * de #359 (`pdf-text.test.ts`) et les sélecteurs de variante, que `cleanText` trie à part. Mesuré
 * avec Unicode 17.0 (Bun 1.4.3) : 4 036 points, sur 4 174 ignorables dont 138 caractères de format.
 * Une autre version d'Unicode peut ranger un point de plus dans les ignorables : relire alors la
 * différence avant de mettre cette liste à jour.
 */
export const IGNORABLES_HORS_FORMAT: readonly (readonly [number, number])[] = [
  [0x034f, 0x034f], // graphème de liaison (CGJ)
  [0x115f, 0x1160], // remplissages hangul
  [0x17b4, 0x17b5], // voyelles inhérentes khmères
  [0x180b, 0x180d], // sélecteurs mongols 1 à 3
  [0x180f, 0x180f], // sélecteur mongol 4
  [0x2065, 0x2065], // non attribué
  [0x3164, 0x3164], // remplissage hangul
  [0xfe00, 0xfe0f], // sélecteurs de variante 1 à 16
  [0xffa0, 0xffa0], // remplissage hangul demi-chasse
  [0xfff0, 0xfff8], // non attribués
  [0xe0000, 0xe0000], // non attribué
  [0xe0002, 0xe001f], // non attribués
  [0xe0080, 0xe0fff], // non attribués, sélecteurs idéographiques (U+E0100 à U+E01EF), non attribués
];

/** Un octet par point, à partir de `premier` : de quoi écrire un message dans une plage invisible. */
export function cacheDans(premier: number, texte: string): string {
  return [...Buffer.from(texte)]
    .map((octet) => String.fromCodePoint(premier + octet))
    .join("");
}
