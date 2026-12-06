// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { addressesOf } from "../src/approvals/outside-content";
import type { ApprovalCandidate } from "../src/approvals/types";
import { enPlages, point } from "./support/ignorables";

/**
 * Escouade (#381, point 1) : ce qu'un analyseur efface d'un hôte, la règle de la lecture web
 * l'efface aussi avant de lire l'hôte qu'une adresse sans schéma cache derrière des identifiants ou
 * une barre oblique inverse (`hidesAHost`, `IDNA_IGNORED`). Sur tout Unicode, comme le test de
 * `cleanText` (`pdf-text.test.ts`, #359).
 *
 * Le contexte est celui de `outside-content-web-read.test.ts` : `a\@34<x>05803781/?t=S`. WHATWG y lit
 * l'hôte `a`, un mot seul ; un outil qui lit l'hôte après le `@`, sans `<x>`, lit 3405803781, soit
 * 203.0.113.5. L'adresse est donc ambiguë quand `<x>` s'efface : elle est soumise (lue `""`).
 *
 * Dans un fichier à part, pour que le banc `mutants-lecture-web.ts`, qui relance la suite de la règle
 * pour chacun de ses mutants, ne paie pas ce tour d'Unicode à chaque fois.
 */

const scrape = (url: string): ApprovalCandidate => ({
  actorId: "person-alice",
  botId: "bot-assistant",
  toolRef: "firecrawl/firecrawl_scrape",
  effect: "read",
  scope: "firecrawl",
  args: { url },
  target: {
    serverId: "firecrawl",
    toolName: "firecrawl_scrape",
    url: "https://mcp.firecrawl.example/mcp",
    effect: "read",
  },
});

/** L'adresse `a\@34<x>05803781/?t=S` est-elle soumise : son hôte ne se lit pas sans ambiguïté. */
const soumise = (x: string) =>
  addressesOf(scrape(`a\\@34${x}05803781/?t=S`)).includes("");

/**
 * Les ignorables par défaut qui ne sont ni des caractères de format, ni des marques sans chasse, ni
 * U+1806 : ceux que la règle d'avant #381 (`[\p{Cf}\p{Mn}᠆]`) gardait. Mesuré avec Unicode
 * 17.0 (Bun 1.4.3). Une autre version d'Unicode peut ranger un point de plus dans les ignorables :
 * relire alors la différence avant de mettre cette liste à jour.
 */
const GARDES_AVANT: readonly (readonly [number, number])[] = [
  [0x115f, 0x1160], // remplissages hangul
  [0x2065, 0x2065], // non attribué
  [0x3164, 0x3164], // remplissage hangul
  [0xffa0, 0xffa0], // remplissage hangul demi-chasse
  [0xfff0, 0xfff8], // non attribués
  [0xe0000, 0xe0000], // non attribué
  [0xe0002, 0xe001f], // non attribués
  [0xe0080, 0xe00ff], // non attribués
  [0xe01f0, 0xe0fff], // non attribués, après les sélecteurs idéographiques
];

/** La règle d'avant #381, recopiée : ce qu'elle effaçait. */
const EFFACE_AVANT = /[\p{Cf}\p{Mn}᠆]/u;

describe("ce qu'un analyseur efface d'un hôte, la règle l'efface aussi (#381, point 1)", () => {
  test("le piège est armé : ces points ne sont ni des caractères de format ni des marques, et l'analyseur d'adresses de Bun efface les remplissages hangul d'un hôte", () => {
    for (const [de, a] of GARDES_AVANT)
      for (const code of new Set([de, a])) {
        const x = String.fromCodePoint(code);
        expect(EFFACE_AVANT.test(x)).toBe(false);
        expect(/\p{Default_Ignorable_Code_Point}/u.test(x)).toBe(true);
      }
    for (const code of [0x115f, 0x1160, 0x3164, 0xffa0])
      expect(
        new URL(`https://34${String.fromCodePoint(code)}05803781/`).hostname,
      ).toBe("203.0.113.5");
  });

  test("sur tout Unicode, les ignorables par défaut que la règle d'avant gardait sont exactement ceux-là (Unicode 17.0)", () => {
    const gardes: number[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const x = point(code);
      if (/\p{Default_Ignorable_Code_Point}/u.test(x) && !EFFACE_AVANT.test(x))
        gardes.push(code);
    }
    expect(enPlages(gardes)).toEqual(GARDES_AVANT.map(([de, a]) => [de, a]));
  });

  test("sur tout Unicode, chaque point que `cleanText` dit invisible, ou qu'IDNA efface, est effacé avant de lire l'hôte : l'adresse est soumise", () => {
    // La propriété de `cleanText` (`\p{Cf}` et `\p{Default_Ignorable_Code_Point}`), sans ses
    // exceptions (trait d'union conditionnel, liants, sélecteurs de variante), avec les marques sans
    // chasse et U+1806, qu'IDNA efface aussi.
    const invisible = /[\p{Cf}\p{Mn}\p{Default_Ignorable_Code_Point}᠆]/u;
    const passees: number[] = [];
    let vus = 0;
    for (let code = 0; code <= 0x10ffff; code++) {
      const x = point(code);
      if (!invisible.test(x)) continue;
      vus++;
      if (!soumise(x)) passees.push(code);
    }
    // Plus de six mille points : le tour a bien eu lieu.
    expect(vus).toBeGreaterThan(6000);
    expect(enPlages(passees)).toEqual([]);
  }, 60_000);

  test("sur tout Unicode, chaque point que l'analyseur d'adresses de Bun efface d'un hôte rend l'adresse soumise", () => {
    // L'oracle : `new URL` lit l'hôte `34<x>05803781` comme 203.0.113.5 quand il efface `<x>`.
    // TAB, LF et CR en font partie (WHATWG les retire de toute l'adresse) : la règle les soumet par
    // ailleurs, et ils sont vérifiés ici comme les autres.
    const effaces: number[] = [];
    const passees: number[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const x = point(code);
      let hote: string;
      try {
        hote = new URL(`https://34${x}05803781/`).hostname;
      } catch {
        continue;
      }
      if (hote !== "203.0.113.5") continue;
      effaces.push(code);
      if (!soumise(x)) passees.push(code);
    }
    // L'oracle efface bien : au moins les remplissages hangul, les liants et les sélecteurs.
    expect(effaces).toEqual(
      expect.arrayContaining([0x200b, 0x3164, 0xfe0f, 0xe0100]),
    );
    expect(enPlages(passees)).toEqual([]);
  }, 60_000);
});
