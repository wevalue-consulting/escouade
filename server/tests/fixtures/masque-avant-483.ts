// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, revues de la PR 842) : le repérage d'un secret tel qu'il était avant #483, figé.
 * C'est la référence du test différentiel (`repere-secret-differentiel.test.ts`) : ce qui était un
 * secret pour ce code doit l'être encore pour le repérage d'aujourd'hui. Copie de
 * `maskSecretsInText` (`server/src/approvals/types.ts`) sur `main` au commit `c4154a9`, après #818.
 * Ne pas la mettre à jour avec le code : elle dit ce que faisait l'ancien.
 *
 * Avant #483, un texte sous un nom qui ne porte pas de secret (`command`, `url`, `text`) était
 * refusé avant la carte exactement quand ce masque le changeait : `hidesSecret({ command: texte })`
 * valait `masqueAvant483(texte) !== texte`.
 */

/** Le masque d'avant #483 : `password=…`, `token: …`, `secret=…`, `api_key=…`, `Bearer …`. */
export function masqueAvant483(texte: string): string {
  return texte
    .replace(
      /((?:password|token|secret|api[_-]?key)\s*[=:]\s*)(?!\[private value\](?:[\s;]|$))[^\s;]+/gi,
      "$1[private value]",
    )
    .replace(
      /Bearer\s+(?!\[private value\](?:\s|$))\S+/gi,
      "Bearer [private value]",
    );
}

/** Vrai quand ce texte était un secret avant #483 : masqué, donc refusé avant la carte. */
export function secretAvant483(texte: string): boolean {
  return masqueAvant483(texte) !== texte;
}
