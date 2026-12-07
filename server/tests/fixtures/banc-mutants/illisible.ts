// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#495) : un script de mutants factice, pour `banc-mutants-illisible.test.ts`. Il passe par
 * le banc commun (`server/scripts/support/mutants.ts`) des mutants du module BANC_CIBLE, que le test
 * écrit ainsi, à côté d'un `voisin.ts` qui exporte `un = 1` :
 *
 *   import { un } from "./voisin.ts";
 *   export const valeur = un;
 *   export const lettres = (texte: string) => /^[a-z]+$/.test(texte);
 *   export const chiffres = new RegExp("^[0-9]+$");
 *
 * La suite `suite-import.ts` le charge et vérifie que `valeur` vaut 1. La suite `suite-texte.ts` relit
 * son texte, sans l'importer, et vérifie sa ligne d'import. Selon BANC_CAS :
 * - `syntaxe` : un mutant qui s'applique, puis trois mutants dont le fichier ne s'analyse plus. Le
 *   banc doit les dire INVALIDE et s'arrêter avant toute suite, au contrôle à sec comme au passage
 *   entier :
 *   2. une erreur que l'analyseur de bun voit ;
 *   3. une expression régulière littérale invalide, et 4. un `delete` interdit en mode strict, que cet
 *      analyseur laisse passer et que JavaScriptCore refuse en compilant le module (#517).
 * - `chargement` : trois mutants dont la cible ne se charge plus, puis deux mutants qu'un test tue.
 *   1. Le module importé n'existe plus. Ses deux suites : `suite-texte.ts` le tue, mais il doit rester
 *      INVALIDE, puisque la cible ne se charge plus dans l'autre.
 *   2. Le nom importé n'existe plus.
 *   3. L'expression régulière construite au chargement ne se compile plus : le module se compile,
 *      c'est `new RegExp` qui lève en s'exécutant.
 *   4. La valeur lue change : tué par `suite-import.ts`.
 *   5. Le même texte que le 1, avec `suite-texte.ts` seule : tué. C'est ce qui montre que cette suite
 *      tue bien le 1, et que le 1 est INVALIDE malgré elle.
 *
 *   Les trois premiers doivent être INVALIDE, ni tués ni survivants, et le banc doit échouer.
 *
 * Le test lance ce script au lieu d'importer le banc : à l'import, le banc pose ses écouteurs de
 * signaux sur le processus qui l'importe, ici ce serait le lanceur de tests.
 */
import { join, relative } from "node:path";
import { jouerLesMutants, ROOT } from "../../../scripts/support/mutants";

const cible = process.env.BANC_CIBLE;
if (!cible) {
  console.error(
    "BANC_CIBLE manque : ce script se lance par banc-mutants-illisible.test.ts.",
  );
  process.exit(2);
}
const suite = join(import.meta.dir, "suite-import.ts");
const relecture = join(import.meta.dir, "suite-texte.ts");
// Le banc joint ce chemin à la racine du dépôt : un chemin absolu n'y serait pas pris tel quel.
const file = relative(ROOT, cible);

const LA_VALEUR_CHANGE = {
  name: "la valeur lue change",
  group: "valeur",
  file,
  from: "export const valeur = un;",
  to: "export const valeur = un + 1;",
  suites: [suite],
};

switch (process.env.BANC_CAS) {
  case "syntaxe":
    await jouerLesMutants(
      [
        LA_VALEUR_CHANGE,
        {
          name: "le fichier ne s'analyse plus",
          group: "syntaxe",
          file,
          from: "export const valeur = un;",
          to: "export const valeur = un +;",
          suites: [suite],
        },
        {
          name: "l'expression régulière littérale ne se compile plus",
          group: "syntaxe",
          file,
          from: "/^[a-z]+$/",
          to: "/^([a-z]+$/",
          suites: [suite],
        },
        {
          name: "un delete interdit en mode strict",
          group: "syntaxe",
          file,
          from: "export const valeur = un;",
          to: "export const valeur = un;\nexport function oublie() {\n  delete valeur;\n}",
          suites: [suite],
        },
      ],
      { needsDatabase: new Set() },
    );
    break;
  case "chargement":
    await jouerLesMutants(
      [
        {
          name: "le module importé n'existe plus",
          group: "import",
          file,
          from: '"./voisin.ts"',
          to: '"./voisin-absent.ts"',
          suites: [suite, relecture],
        },
        {
          name: "le nom importé n'existe plus",
          group: "import",
          file,
          from: "import { un }",
          to: "import { deux as un }",
          suites: [suite],
        },
        {
          name: "l'expression régulière construite au chargement ne se compile plus",
          group: "expression",
          file,
          from: '"^[0-9]+$"',
          to: '"^([0-9]+$"',
          suites: [suite],
        },
        LA_VALEUR_CHANGE,
        {
          name: "le module importé change, vu par la seule relecture",
          group: "relecture",
          file,
          from: '"./voisin.ts"',
          to: '"./voisin-absent.ts"',
          suites: [relecture],
        },
      ],
      { needsDatabase: new Set() },
    );
    break;
  default:
    console.error("BANC_CAS : syntaxe ou chargement.");
    process.exit(2);
}
