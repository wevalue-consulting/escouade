// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { setLocale } from "@/lib/i18n";
import { managePaths } from "@/lib/manage-paths";

/**
 * Escouade (#197, spec 11 §3 et §6) : le côté français de `t()` suit les mots que le glossaire a
 * tranchés (`docs/souverainete/glossaire-interface.md`, questions 3 et 4 de la spec 11).
 *
 * Le test lit chaque fichier de `app/src` par l'arbre syntaxique et relève le texte français :
 * - le premier argument de `t(fr, en)` ;
 * - les deux formes françaises de `plural(n, un, plusieurs, enUn, enPlusieurs)` ;
 * - la branche française d'un `locale() === "en" ? … : …`, et de ses variantes.
 * Dans ces textes, un appel imbriqué à `t()` ou `plural()` ne compte que par son côté français.
 *
 * Chaque règle dit le mot écarté et celui qui le remplace. Une règle ajoutée ici vaut pour toute
 * l'application : un texte nouveau qui l'enfreint fait échouer le test, avec son fichier et sa
 * ligne.
 */

const REPO = join(import.meta.dir, "..", "..");
const APP = join(REPO, "app", "src");

type Regle = { motif: RegExp; ecarte: string; remplace: string };

const REGLES: Regle[] = [
  {
    motif: /plugin/i,
    ecarte: "plugin",
    remplace:
      "« application », écran compris : l'écran « Plugins » s'appelle « Applications »",
  },
  {
    motif: /connecteur/i,
    ecarte: "connecteur",
    remplace: "« application »",
  },
  {
    motif: /\be-?mails?\b/i,
    ecarte: "e-mail",
    remplace: "« courriel », « adresse de courriel »",
  },
  {
    motif: /’/,
    ecarte: "l'apostrophe courbe (’)",
    remplace:
      "l'apostrophe droite ('), que pose bun scripts/apostrophe-droite.ts",
  },
];

type Texte = { file: string; line: number; text: string };

const LOCALE_A_GAUCHE = /^locale\(\)(===|!==|==|!=)["'](en|fr)["']$/;
const LOCALE_A_DROITE = /^["'](en|fr)["'](===|!==|==|!=)locale\(\)$/;

/** `locale() === "en"`, `locale() !== "fr"` et leurs variantes : si la branche « vrai » est l'anglaise. */
function anglaisSiVrai(condition: ts.Expression): boolean | undefined {
  const text = condition.getText().replace(/\s+/g, "");
  const gauche = text.match(LOCALE_A_GAUCHE);
  const droite = text.match(LOCALE_A_DROITE);
  const operateur = gauche?.[1] ?? droite?.[2];
  const langue = gauche?.[2] ?? droite?.[1];
  if (!operateur || !langue) return undefined;
  return (langue === "en") === operateur.startsWith("=");
}

function estAppel(node: ts.Node, nom: string): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === nom
  );
}

/** Les arguments français d'un appel à `t()` ou `plural()`, ou la branche française d'un choix de langue. */
function partiesFrancaises(node: ts.Node): ts.Node[] | undefined {
  if (estAppel(node, "t")) return node.arguments.slice(0, 1);
  if (estAppel(node, "plural")) return node.arguments.slice(1, 3);
  if (ts.isConditionalExpression(node)) {
    const anglais = anglaisSiVrai(node.condition);
    if (anglais !== undefined)
      return [anglais ? node.whenFalse : node.whenTrue];
  }
  return undefined;
}

/** Les morceaux de texte d'un passage français, côté français seulement de ce qu'il imbrique. */
function morceaux(node: ts.Node, out: string[]): void {
  const francais = partiesFrancaises(node);
  if (francais) {
    for (const partie of francais) morceaux(partie, out);
    return;
  }
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node)
  ) {
    out.push(node.text);
    return;
  }
  ts.forEachChild(node, (child) => morceaux(child, out));
}

/** Chaque texte français d'une source : un par appel à `t()` ou `plural()`, ou par choix de langue. */
function textesFrancais(source: string, file: string): Texte[] {
  const arbre = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const trouves: Texte[] = [];
  const visiter = (node: ts.Node) => {
    const francais = partiesFrancaises(node);
    if (!francais) {
      ts.forEachChild(node, visiter);
      return;
    }
    for (const partie of francais) {
      const out: string[] = [];
      morceaux(partie, out);
      const text = out.join("…").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const line =
        arbre.getLineAndCharacterOfPosition(partie.getStart(arbre)).line + 1;
      trouves.push({ file, line, text });
    }
  };
  visiter(arbre);
  return trouves;
}

function* fichiers(dossier: string): Generator<string> {
  for (const name of readdirSync(dossier)) {
    const path = join(dossier, name);
    if (statSync(path).isDirectory()) yield* fichiers(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

const TEXTES = [...fichiers(APP)].flatMap((path) =>
  textesFrancais(readFileSync(path, "utf8"), relative(REPO, path)),
);

describe("le côté français de t() suit le glossaire (#197)", () => {
  test("le relevé lit bien les textes de l'application", () => {
    // Un relevé qui ne trouverait plus rien laisserait passer n'importe quel mot.
    expect(TEXTES.length).toBeGreaterThan(3000);
    expect(
      textesFrancais(
        [
          't("Plugins", "Plugins");',
          'plural(n, "un e-mail", "des e-mails", "an email", "emails");',
          'locale() === "en" ? "Plugin" : "Connecteur";',
          '"fr" !== locale() ? "Plugin" : "Connecteur";',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source à relire, pas un gabarit.
          't(`Le ${t("connecteur", "connector")} est prêt`, "Ready");',
        ].join("\n"),
        "exemple.ts",
      ),
    ).toEqual([
      { file: "exemple.ts", line: 1, text: "Plugins" },
      { file: "exemple.ts", line: 2, text: "un e-mail" },
      { file: "exemple.ts", line: 2, text: "des e-mails" },
      { file: "exemple.ts", line: 3, text: "Connecteur" },
      { file: "exemple.ts", line: 4, text: "Connecteur" },
      { file: "exemple.ts", line: 5, text: "Le …connecteur… est prêt" },
    ]);
  });

  for (const regle of REGLES) {
    test(`ni « ${regle.ecarte} » : ${regle.remplace}`, () => {
      const fautes = TEXTES.filter(({ text }) => regle.motif.test(text)).map(
        ({ file, line, text }) => `${file}:${line} « ${text} »`,
      );
      expect(fautes).toEqual([]);
    });
  }
});

describe("l'écran des applications en administration (#197)", () => {
  afterAll(() => setLocale("en"));

  test("s'appelle « Applications » en français, « Plugins » en anglais comme à l'origine", () => {
    setLocale("fr");
    expect(managePaths("team").pluginsLabel).toBe("Applications");
    setLocale("en");
    expect(managePaths("team").pluginsLabel).toBe("Plugins");
  });
});
