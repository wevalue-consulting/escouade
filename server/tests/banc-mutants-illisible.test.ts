// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#495) : un mutant qui rend un fichier illisible n'est compté ni tué ni survivant. Il est
 * INVALIDE, et le banc échoue.
 *
 * Le banc commun comptait « SURVIT » un mutant qui cassait l'analyse du fichier testé (une première
 * version du mutant 84 de la PR 474) : aucun test nommé n'échouait, puisque aucun ne se lançait. Ce
 * « SURVIT » faisait chercher un trou dans les tests qui n'existait pas. Deux cas :
 * - **une erreur de syntaxe** se voit avant toute suite, en analysant le fichier muté
 *   (`erreurDAnalyse`, par `textesQuiNeSAppliquentPas`) : le banc s'arrête, au contrôle à sec de la
 *   CI comme au passage entier. Depuis #517, l'analyse compile aussi le module avec JavaScriptCore,
 *   sans l'exécuter : une expression régulière littérale invalide ou un `delete` interdit en mode
 *   strict, que l'analyseur de bun laisse passer, y sont vus ;
 * - **une erreur d'import** (module ou nom absent), ou **une expression régulière invalide construite
 *   au chargement** (`new RegExp`), ne se voit qu'au chargement : le banc la lit dans ce que bun écrit
 *   hors de tout test (`erreursDeChargement`), et le mutant est INVALIDE même si un test d'une autre
 *   suite le tue.
 *
 * Les cas de bout en bout lancent le pilote `fixtures/banc-mutants/illisible.ts` au lieu d'importer le
 * banc, qui pose ses écouteurs de signaux à l'import.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  erreurDAnalyse,
  erreursDeChargement,
  numerosDemandes,
  textesQuiNeSAppliquentPas,
} from "../scripts/support/banc";

const PILOTE = join(
  import.meta.dir,
  "fixtures",
  "banc-mutants",
  "illisible.ts",
);
const CIBLE = [
  'import { un } from "./voisin.ts";',
  "export const valeur = un;",
  "export const lettres = (texte: string) => /^[a-z]+$/.test(texte);",
  'export const chiffres = new RegExp("^[0-9]+$");',
  "",
].join("\n");

let dossiers: string[] = [];
afterEach(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
  dossiers = [];
});

function dossierDeTest(): string {
  const dossier = mkdtempSync(join(tmpdir(), "banc-mutants-illisible-"));
  dossiers.push(dossier);
  return dossier;
}

/** Un fichier à muter, avec ce contenu. */
function fichier(nom: string, contenu: string): string {
  const chemin = join(dossierDeTest(), nom);
  writeFileSync(chemin, contenu);
  return chemin;
}

/** Le module que mutent les pilotes, à côté de son voisin, et la marque des suites lancées. */
function cibleEtMarque(): { cible: string; marque: string } {
  const dossier = dossierDeTest();
  writeFileSync(join(dossier, "voisin.ts"), "export const un = 1;\n");
  const cible = join(dossier, "cible.ts");
  writeFileSync(cible, CIBLE);
  return { cible, marque: join(dossier, "marque.txt") };
}

async function piloter(
  env: Record<string, string>,
  pilote = PILOTE,
): Promise<{ code: number | null; sortie: string; erreurs: string }> {
  const environnement: Record<string, string | undefined> = {
    ...process.env,
    ...env,
  };
  // Sans base, et au contrôle à sec seulement quand le test le demande.
  delete environnement.TEST_DATABASE_URL;
  if (env.BANC_A_SEC === undefined) delete environnement.BANC_A_SEC;
  const enfant = Bun.spawn([process.execPath, pilote], {
    env: environnement,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [sortie, erreurs] = await Promise.all([
    new Response(enfant.stdout).text(),
    new Response(enfant.stderr).text(),
  ]);
  await enfant.exited;
  return { code: enfant.exitCode, sortie, erreurs };
}

describe("un mutant dont le fichier ne s'analyse plus est INVALIDE, avant toute suite (#495)", () => {
  test("le fichier muté est analysé selon son extension, et rien d'autre ne l'est", () => {
    const ts = fichier("module.ts", "export const a = 1;\n");
    const tsx = fichier("vue.tsx", "export const A = () => <div>a</div>;\n");
    const md = fichier("guide.md", "# Titre\n\nUn texte.\n");
    expect(
      textesQuiNeSAppliquentPas([
        // Valides : ni la syntaxe de TypeScript ni le JSX ne sont des erreurs.
        { nom: "type", chemin: ts, edits: [["= 1", "= 1 as number"]] },
        { nom: "jsx", chemin: tsx, edits: [["<div>a</div>", "<p>b</p>"]] },
        // Un fichier qui n'est pas du code n'est pas analysé.
        { nom: "markdown", chemin: md, edits: [["# Titre", "{ ( <"]] },
      ]),
    ).toEqual([]);
    expect(
      textesQuiNeSAppliquentPas([
        { nom: "ts", chemin: ts, edits: [["= 1;", "= ;"]] },
        { nom: "tsx", chemin: tsx, edits: [["</div>", ""]] },
      ]),
    ).toEqual([
      expect.stringMatching(
        /^ts : INVALIDE, le fichier muté ne s'analyse plus : .+ \(ligne 1, colonne \d+\)\.$/,
      ),
      expect.stringMatching(
        /^tsx : INVALIDE, le fichier muté ne s'analyse plus : .+\.$/,
      ),
    ]);
  });

  test("un fichier d'origine qui ne s'analyse pas déjà ne fait pas de faux invalide", () => {
    const casse = fichier(
      "casse.ts",
      "export const a = ;\nexport const b = 1;\n",
    );
    expect(erreurDAnalyse(casse, readFileSync(casse, "utf8"))).toBeString();
    expect(
      textesQuiNeSAppliquentPas([
        { nom: "déjà cassé", chemin: casse, edits: [["= 1", "= 2"]] },
      ]),
    ).toEqual([]);
  });

  test("la compilation par JavaScriptCore voit ce que l'analyseur de bun laisse passer (#517)", () => {
    const ts = fichier(
      "module.ts",
      "let a = 1;\nexport const lettres = (texte: string) => /^[a-z]+$/.test(texte);\n",
    );
    expect(
      textesQuiNeSAppliquentPas([
        { nom: "regex", chemin: ts, edits: [["/^[a-z]+$/", "/^([a-z]+$/"]] },
        {
          nom: "delete",
          chemin: ts,
          edits: [
            ["let a = 1;", "let a = 1;\nexport function f() {\n  delete a;\n}"],
          ],
        },
      ]),
    ).toEqual([
      "regex : INVALIDE, le fichier muté ne s'analyse plus : SyntaxError: Invalid regular expression: missing ) (à la compilation du module).",
      expect.stringMatching(
        /^delete : INVALIDE, le fichier muté ne s'analyse plus : SyntaxError: Cannot delete unqualified property 'a' in strict mode\. \(à la compilation du module\)\.$/,
      ),
    ]);
  });

  test("l'analyse n'exécute rien du fichier, pas même ses imports (#517)", () => {
    const dossier = dossierDeTest();
    const marque = join(dossier, "marque.txt");
    // Exécuté, ce module écrirait la marque, puis lèverait ; son import suivi échouerait.
    const texte = [
      'import { writeFileSync } from "node:fs";',
      'import { absent } from "./nexiste-pas.ts";',
      `writeFileSync(${JSON.stringify(marque)}, "exécuté");`,
      'throw new Error("exécuté");',
      "export const lu = absent;",
      "",
    ].join("\n");
    expect(erreurDAnalyse(join(dossier, "module.ts"), texte)).toBeUndefined();
    expect(
      erreurDAnalyse(
        join(dossier, "module.ts"),
        `${texte}export const f = () => /^([a-z]+$/;\n`,
      ),
    ).toStartWith("SyntaxError: Invalid regular expression");
    expect(existsSync(marque)).toBe(false);
  });

  test("une macro de bun n'est ni chargée ni exécutée : le texte qui en appelle une est INVALIDE (#517)", () => {
    const dossier = dossierDeTest();
    const chargee = join(dossier, "macro-chargee.txt");
    const executee = join(dossier, "macro-executee.txt");
    // Chargé, ce module écrirait une marque ; sa macro exécutée, une autre.
    const macro = join(dossier, "macro.ts");
    writeFileSync(
      macro,
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(chargee)}, "chargé");`,
        "export function m() {",
        `  writeFileSync(${JSON.stringify(executee)}, "exécuté");`,
        "  return 1;",
        "}",
        "",
      ].join("\n"),
    );
    const appel = `import { m } from ${JSON.stringify(macro)} with { type: "macro" };\nexport const v = m();\n`;
    const original = fichier("module.ts", "export const v = 1;\n");
    const avecMacro = fichier("avec-macro.ts", appel);

    expect(
      textesQuiNeSAppliquentPas([
        {
          nom: "macro",
          chemin: original,
          edits: [["export const v = 1;\n", appel]],
        },
        // L'original appelle déjà la macro : il ne s'analyse pas non plus, le mutant n'est pas signalé.
        {
          nom: "déjà là",
          chemin: avecMacro,
          edits: [["export const v = m();", "export const v = m() + 1;"]],
        },
      ]),
    ).toEqual([
      "macro : INVALIDE, le fichier muté ne s'analyse plus : Macros are disabled (ligne 2, colonne 18).",
    ]);
    expect({
      chargee: existsSync(chargee),
      executee: existsSync(executee),
    }).toEqual({ chargee: false, executee: false });
  });

  test("une copie en CRLF s'analyse comme une copie en LF", () => {
    const crlf = fichier(
      "crlf.ts",
      "export const a = 1;\r\nexport const b = 2;\r\n",
    );
    expect(
      textesQuiNeSAppliquentPas([
        {
          nom: "crlf",
          chemin: crlf,
          edits: [["= 1;\nexport", "= 3;\nexport"]],
        },
      ]),
    ).toEqual([]);
  });

  test("le banc s'arrête sur lui avant toute suite, le dit INVALIDE, et rend le fichier", async () => {
    const { cible, marque } = cibleEtMarque();

    const banc = await piloter({
      BANC_CAS: "syntaxe",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(1);
    expect(banc.erreurs).toMatch(
      /2\. le fichier ne s'analyse plus : INVALIDE, le fichier muté ne s'analyse plus : /,
    );
    // #517 : vus en compilant le module, sans l'exécuter.
    expect(banc.erreurs).toContain(
      "3. l'expression régulière littérale ne se compile plus : INVALIDE, le fichier muté ne s'analyse plus : SyntaxError: Invalid regular expression: missing ) (à la compilation du module).",
    );
    expect(banc.erreurs).toContain(
      "4. un delete interdit en mode strict : INVALIDE, le fichier muté ne s'analyse plus : SyntaxError: Cannot delete unqualified property 'valeur' in strict mode.",
    );
    expect(banc.erreurs).toContain(
      "3 mutants ne s'appliquent pas : banc arrêté avant toute suite",
    );
    // Ni tué ni survivant : aucune suite ne s'est lancée, pas même sans mutant.
    expect(banc.sortie).not.toMatch(/tué|SURVIT/);
    expect(existsSync(marque)).toBe(false);
    expect(readFileSync(cible, "utf8")).toBe(CIBLE);
  }, 60_000);

  test("le contrôle à sec de la CI le voit aussi, et échoue", async () => {
    const { cible, marque } = cibleEtMarque();

    const banc = await piloter({
      BANC_A_SEC: "1",
      BANC_CAS: "syntaxe",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(1);
    expect(banc.sortie).toBe("");
    expect(banc.erreurs).toContain(
      "2. le fichier ne s'analyse plus : INVALIDE, le fichier muté ne s'analyse plus : ",
    );
    // #517 : le contrôle à sec voit aussi ce que seule la compilation voit.
    expect(banc.erreurs).toContain(
      "3. l'expression régulière littérale ne se compile plus : INVALIDE",
    );
    expect(banc.erreurs).toContain(
      "4. un delete interdit en mode strict : INVALIDE",
    );
    expect(existsSync(marque)).toBe(false);
  }, 60_000);
});

describe("un mutant dont la cible ne se charge plus est INVALIDE (#495)", () => {
  test("module absent, nom absent, expression régulière invalide construite au chargement : INVALIDE, ni tués ni survivants, et le banc échoue", async () => {
    const { cible, marque } = cibleEtMarque();

    const banc = await piloter({
      BANC_CAS: "chargement",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(1);
    // Le 1 a deux suites, et la seconde le tue (voir le 5) : il reste INVALIDE.
    expect(banc.sortie).toMatch(
      /^INVALIDE +1\. \[import\] le module importé n'existe plus \(error: Cannot find module '\.\/voisin-absent\.ts' from '.+cible\.ts'\)$/m,
    );
    expect(banc.sortie).toMatch(
      /^INVALIDE +2\. \[import\] le nom importé n'existe plus \(SyntaxError: Export named 'deux' not found in module '.+voisin\.ts'\.\)$/m,
    );
    // Le module se compile : c'est `new RegExp`, exécuté au chargement, qui lève.
    expect(banc.sortie).toMatch(
      /^INVALIDE +3\. \[expression\] l'expression régulière construite au chargement ne se compile plus \(SyntaxError: Invalid regular expression: .+\)$/m,
    );
    // Un mutant qui se charge reste jugé par ses tests.
    expect(banc.sortie).toMatch(/^tué +4\. \[valeur\] la valeur lue change$/m);
    // Le texte du 1, avec la seule suite qui le relit : elle le tue bien.
    expect(banc.sortie).toMatch(
      /^tué +5\. \[relecture\] le module importé change, vu par la seule relecture$/m,
    );
    expect(banc.sortie).not.toContain("SURVIT");
    expect(banc.sortie).toContain("\n2/2 mutants tués, 3 invalides.\n");
    expect(banc.erreurs).toContain(
      "Un mutant INVALIDE rend un fichier illisible",
    );
    // `suite-import.ts` : une fois sans mutant, puis une fois pour chacun des mutants 1 à 4.
    expect(readFileSync(marque, "utf8")).toBe("lancée\n".repeat(5));
    expect(readFileSync(cible, "utf8")).toBe(CIBLE);
  }, 60_000);
});

/** Ce que bun 1.4.3 écrit quand un fichier de test ne se charge pas, avec l'erreur donnée. */
function horsDesTests(...lignes: string[]): string {
  return [
    "t.test.ts:",
    "",
    "# Unhandled error between tests",
    "-------------------------------",
    ...lignes,
    "-------------------------------",
    "",
    "",
    " 0 pass",
    " 1 fail",
    " 1 error",
  ].join("\n");
}

describe("un banc qui juge lui-même passe par le juge commun (#517)", () => {
  test("une cible qui ne se charge plus : INVALIDE, et non tué sur le seul code de sortie", async () => {
    const { cible, marque } = cibleEtMarque();

    const banc = await piloter(
      { BANC_CIBLE: cible, BANC_MARQUE: marque },
      join(import.meta.dir, "fixtures", "banc-mutants", "juge-lui-meme.ts"),
    );

    expect(banc.code).toBe(1);
    expect(banc.sortie).toMatch(
      /^INVALIDE le module importé n'existe plus \(error: Cannot find module '\.\/voisin-absent\.ts' from '.+cible\.ts'\)$/m,
    );
    expect(banc.sortie).toMatch(/^tué +la valeur lue change$/m);
    // #542 : un échec hors de tout test nommé ne tue pas, et il est dit.
    expect(banc.sortie).toMatch(
      /^SURVIT +le module lève en se chargeant \(la suite échoue, mais aucun test nommé\)$/m,
    );
    expect(banc.sortie).toContain("\n1/2 mutants tués, 1 invalide.\n");
    expect(banc.erreurs).toContain(
      "Un mutant INVALIDE rend un fichier illisible",
    );
    // Une fois sans mutant, une fois par mutant.
    expect(readFileSync(marque, "utf8")).toBe("lancée\n".repeat(4));
    expect(readFileSync(cible, "utf8")).toBe(CIBLE);
  }, 60_000);

  test("une suite qui échoue hors de tout test, sans mutant, arrête le banc (#542)", async () => {
    const { cible, marque } = cibleEtMarque();
    writeFileSync(cible, `${CIBLE}\nthrow new Error("déjà cassé");\n`);

    const banc = await piloter(
      { BANC_CIBLE: cible, BANC_MARQUE: marque },
      join(import.meta.dir, "fixtures", "banc-mutants", "juge-lui-meme.ts"),
    );

    expect(banc.code).toBe(1);
    expect(banc.sortie).toBe("");
    expect(banc.erreurs).toContain("échoue sans mutant : rien à mesurer.");
    expect(readFileSync(marque, "utf8")).toBe("lancée\n");
  }, 60_000);

  test("plusieurs suites : un INVALIDE l'emporte sur un échec d'une autre, quel que soit l'ordre (#542)", async () => {
    const juger = async (...verdicts: string[]) => {
      const run = Bun.spawnSync([
        process.execPath,
        join(
          import.meta.dir,
          "fixtures",
          "banc-mutants",
          "ordre-des-suites.ts",
        ),
        ...verdicts,
      ]);
      return JSON.parse(run.stdout.toString());
    };
    expect(await juger("tué", "invalide")).toEqual({
      lues: ["tué", "invalide"],
      verdict: "invalide",
    });
    expect(await juger("invalide", "tué")).toEqual({
      lues: ["invalide"],
      verdict: "invalide",
    });
    expect(await juger("survit", "tué", "survit")).toEqual({
      lues: ["survit", "tué", "survit"],
      verdict: "tué",
    });
    expect(await juger("survit", "survit")).toEqual({
      lues: ["survit", "survit"],
      verdict: "survit",
    });
  });

  test("tout le code de l'app s'analyse : un mutant illisible y serait vu (#542)", () => {
    // Un fichier d'origine que l'analyseur refuse cache l'erreur de son mutant (`erreurDAnalyse`).
    const app = join(import.meta.dir, "..", "..", "app", "src");
    const lus = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(app)];
    expect(lus.length).toBeGreaterThan(100);
    const illisibles = lus.flatMap((nom) => {
      const chemin = join(app, nom);
      const erreur = erreurDAnalyse(chemin, readFileSync(chemin, "utf8"));
      return erreur === undefined ? [] : [`${nom} : ${erreur}`];
    });
    expect(illisibles).toEqual([]);
  }, 30_000);

  test("les numéros demandés : les entiers strictement positifs, dans leur ordre", () => {
    expect(numerosDemandes([])).toEqual([]);
    expect(numerosDemandes(["3", "7"])).toEqual([3, 7]);
    expect(numerosDemandes(["0", "-1", "deux", "2.5", "", "4"])).toEqual([4]);
  });
});

describe("les erreurs de chargement se lisent hors de tout test, et seulement là (#495)", () => {
  test("module, paquet, nom importé, défaut ou nom réexporté absents, expression régulière invalide", () => {
    for (const erreur of [
      "error: Cannot find module './absent' from '/d/cible.ts'",
      "error: Cannot find package 'absent' from '/d/cible.ts'",
      "SyntaxError: Export named 'deux' not found in module '/d/voisin.ts'.",
      "SyntaxError: Missing 'default' export in module '/d/voisin.ts'.",
      "SyntaxError: export 'deux' not found in './voisin'",
      "SyntaxError: Invalid regular expression: missing )",
    ])
      expect(erreursDeChargement(horsDesTests(erreur))).toEqual([erreur]);
  });

  test("ni une erreur de syntaxe, ni une erreur levée au chargement, ni l'erreur d'un test nommé", () => {
    // Une erreur de syntaxe : vue avant toute suite par l'analyse du fichier muté.
    expect(
      erreursDeChargement(
        horsDesTests(
          "1 | export const f = () => { return 1;",
          "                                      ^",
          "error: Unexpected end of file",
          "    at /d/cible.ts:1:35",
        ),
      ),
    ).toEqual([]);
    // Le fichier se lit : c'est son code qui lève au chargement.
    expect(
      erreursDeChargement(
        horsDesTests(
          '1 | throw new Error("au chargement");',
          "error: au chargement",
          "      at /d/cible.ts:1:11",
        ),
      ),
    ).toEqual([]);
    // Un test nommé qui échoue sur une SyntaxError a tué le mutant.
    expect(
      erreursDeChargement(
        [
          "t.test.ts:",
          "SyntaxError: Export named 'deux' not found in module '/d/voisin.ts'.",
          "(fail) importe dans le test [1.05ms]",
          "SyntaxError: JSON Parse error: Expected '}'",
          "(fail) json [0.05ms]",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});
