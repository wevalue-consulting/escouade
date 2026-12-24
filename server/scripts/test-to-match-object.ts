// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect } from "bun:test";

/**
 * `toMatchObject` refuse les valeurs que bun ne compare pas (#784).
 *
 * Bun 1.4.3 descend dans la valeur attendue par ses clés énumérables. Une `Date`, une `Map` ou une
 * `Error` n'en a pas : `expect({ d: new Date(1) }).toMatchObject({ d: new Date(2) })` passe, et
 * l'assertion ne vérifie rien. Le garde lève donc une erreur dès qu'une telle valeur est attendue, à
 * n'importe quelle profondeur, et dit où. Il est chargé par `test-preload.ts`, avant tout test :
 * lire la valeur au moment de l'appel voit aussi une date rangée dans une variable, ce qu'une lecture
 * du source ne voit pas.
 *
 * Un comparateur asymétrique (`expect.any(Date)`, `expect.objectContaining({ d })`) reste permis :
 * bun compare ce qu'il porte.
 */
const NON_COMPAREES = new Set([
  "ArrayBuffer",
  "Blob",
  "Boolean",
  "DataView",
  "Date",
  "Error",
  "FormData",
  "Function",
  "AsyncFunction",
  "Headers",
  "Map",
  "Number",
  "RegExp",
  "Set",
  "URLSearchParams",
]);

/** Le chemin et le type de la première valeur que bun ne comparerait pas, ou `undefined`. */
export function valeurNonComparee(
  attendue: unknown,
  chemin = "",
  vues = new Set<unknown>(),
): { chemin: string; type: string } | undefined {
  if (
    attendue === null ||
    (typeof attendue !== "object" && typeof attendue !== "function") ||
    vues.has(attendue)
  )
    return undefined;
  vues.add(attendue);
  if (
    typeof (attendue as { asymmetricMatch?: unknown }).asymmetricMatch ===
    "function"
  )
    return undefined;
  const type = Object.prototype.toString.call(attendue).slice(8, -1);
  if (NON_COMPAREES.has(type)) return { chemin, type };
  for (const [cle, valeur] of Object.entries(attendue)) {
    const trouvee = valeurNonComparee(
      valeur,
      chemin ? `${chemin}.${cle}` : cle,
      vues,
    );
    if (trouvee) return trouvee;
  }
  return undefined;
}

const matchers = Object.getPrototypeOf(expect(undefined)) as {
  toMatchObject: (this: unknown, ...args: unknown[]) => unknown;
};
const origine = matchers.toMatchObject;

matchers.toMatchObject = function toMatchObject(...args) {
  const trouvee = valeurNonComparee(args[0]);
  if (trouvee)
    throw new Error(
      `toMatchObject ne compare pas une valeur de type ${trouvee.type} (${trouvee.chemin || "la valeur attendue elle-même"}) : ` +
        "bun laisserait passer n'importe laquelle. Comparez ce champ à part, avec toEqual ou toBe.",
    );
  return origine.apply(this, args);
};
