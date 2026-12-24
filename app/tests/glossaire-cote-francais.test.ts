// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  PERSON_MESSAGE_CODES,
  personMessageSamples,
} from "@openbot/shared/person-messages";
import ts from "typescript";
import { setLocale } from "@/lib/i18n";
import { managePaths } from "@/lib/manage-paths";

/**
 * Escouade (#197, spec 11 §3 et §6) : le côté français de `t()`, et des tables de mots (#602), suit
 * les mots que le glossaire a tranchés (`docs/souverainete/glossaire-interface.md`, questions 3 et 4
 * de la spec 11).
 *
 * Le test lit chaque fichier de `app/src` et de `shared/` par l'arbre syntaxique et relève le texte
 * français :
 * - le premier argument de `t(fr, en)` ;
 * - les deux formes françaises de `plural(n, un, plusieurs, enUn, enPlusieurs)` ;
 * - la branche française d'un `locale() === "en" ? … : …`, et de ses variantes ;
 * - #602 : les tables de mots en français, celles de `shared/` (`audit-words-fr.ts`,
 *   `tool-name-fr.ts`) comme celles de `app/src/lib/i18n/`. Une table française porte un nom en
 *   `_FR` ou `FRENCH` (`OWN_TOOL_WORDS_FR`, `SUBJECT_FRENCH`) : chacune de ses valeurs est un texte,
 *   jamais ses clés, qui sont des noms enregistrés (`plugin.grants_changed`) ou la phrase anglaise
 *   (`Asking another Bot`) ;
 * - #602 : la valeur d'une propriété `fr` (`{ en: "…", fr: "…" }`).
 * Dans ces textes, un appel imbriqué à `t()` ou `plural()` ne compte que par son côté français.
 *
 * #602 : le catalogue des messages (`shared/person-messages.ts`) est lu en plus par ses textes
 * français, un par code, tels que `personMessageSamples()` les écrit. Sa syntaxe ne compte pas : les
 * refus d'un PDF ou d'un document Office passent par une aide, `pdf(fr, en, params)`, que l'arbre
 * syntaxique ne lit pas.
 *
 * #881 : dans `shared/`, un texte français peut aussi être choisi par une variable (`fr ? … : …`,
 * `if (language === "fr") return …`) ou rendu par une fonction. Ces formes ne se comptent pas : chaque
 * chaîne de `shared/` est donc lue, quelle que soit sa place, et seuls un identifiant, une phrase
 * anglaise et la valeur d'une propriété `en` sont excusés.
 *
 * Chaque règle dit le mot écarté et celui qui le remplace. Une règle ajoutée ici vaut pour toute
 * l'application : un texte nouveau qui l'enfreint fait échouer le test, avec son fichier et sa
 * ligne, ou son code pour le catalogue.
 */

const REPO = join(import.meta.dir, "..", "..");
const APP = join(REPO, "app", "src");
const SHARED = join(REPO, "shared");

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

/** Le nom d'une table de mots en français : `OWN_TOOL_WORDS_FR`, `FRENCH`, `SUBJECT_FRENCH`. */
const TABLE_FRANCAISE = /(^|_)(FR|FRENCH)$/;

/** L'expression sous ses `as`, `satisfies` et parenthèses. */
function nue(expression: ts.Expression): ts.Expression {
  if (
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  )
    return nue(expression.expression);
  return expression;
}

/**
 * Les valeurs d'une table française, une par entrée, sans ses clés : celles d'un objet, ou la
 * seconde moitié de chaque paire d'un `new Map([[clé, valeur], …])`. Sinon, la table entière.
 */
function valeurs(table: ts.Expression): ts.Node[] {
  const expression = nue(table);
  if (ts.isObjectLiteralExpression(expression))
    return expression.properties.map((propriete) =>
      ts.isPropertyAssignment(propriete) ? propriete.initializer : propriete,
    );
  if (
    ts.isNewExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "Map"
  ) {
    const paires = expression.arguments?.[0];
    if (paires && ts.isArrayLiteralExpression(paires))
      return paires.elements.map((paire) =>
        ts.isArrayLiteralExpression(paire) && paire.elements[1]
          ? paire.elements[1]
          : paire,
      );
  }
  return [expression];
}

/**
 * Les parties françaises d'un nœud : les arguments français d'un appel à `t()` ou `plural()`, la
 * branche française d'un choix de langue, les valeurs d'une table française, la valeur d'une
 * propriété `fr`.
 */
function partiesFrancaises(node: ts.Node): ts.Node[] | undefined {
  if (estAppel(node, "t")) return node.arguments.slice(0, 1);
  if (estAppel(node, "plural")) return node.arguments.slice(1, 3);
  if (ts.isConditionalExpression(node)) {
    const anglais = anglaisSiVrai(node.condition);
    if (anglais !== undefined)
      return [anglais ? node.whenFalse : node.whenTrue];
  }
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    TABLE_FRANCAISE.test(node.name.text) &&
    node.initializer
  )
    return valeurs(node.initializer);
  if (
    ts.isPropertyAssignment(node) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
    node.name.text === "fr"
  )
    return [node.initializer];
  return undefined;
}

/** Les morceaux de texte d'un passage français, côté français seulement de ce qu'il imbrique. */
function morceaux(node: ts.Node, out: string[]): void {
  const francais = partiesFrancaises(node);
  if (francais) {
    for (const partie of francais) morceaux(partie, out);
    return;
  }
  // Une clé n'est pas un texte : `{ "plugin.grants_changed": "…" }`.
  if (ts.isPropertyAssignment(node)) {
    morceaux(node.initializer, out);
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

/** Un nom enregistré, une route ou un code : `plugin.grants_changed`, `/admin/plugins`. */
const IDENTIFIANT = /^(?=.*[._:/])[\w.:/@-]+$/;
const MOT_ANGLAIS = /\b(the|your|and|with|of|to|in|that|this|for|is|are)\b/i;
const MARQUE_FRANCAISE =
  /[àâçéèêëîïôùûœ«»]|\b(le|la|les|un|une|des|du|de|et|ou|votre|vos|par|pour|dans)\b|\b[ldnsc]['’]/i;

/** Vrai pour un texte qu'aucune règle du français ne concerne. Dans le doute, il est lu. */
function horsDuFrancais(text: string): boolean {
  return (
    IDENTIFIANT.test(text) ||
    (MOT_ANGLAIS.test(text) && !MARQUE_FRANCAISE.test(text))
  );
}

/** #881 : chaque chaîne d'une source, quelle que soit sa place, sauf ce qui n'est pas du français. */
function chaines(source: string, file: string): Texte[] {
  const arbre = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const trouves: Texte[] = [];
  const visiter = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "en"
    )
      return;
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      node.text.trim() &&
      !horsDuFrancais(node.text)
    )
      trouves.push({
        file,
        line:
          arbre.getLineAndCharacterOfPosition(node.getStart(arbre)).line + 1,
        text: node.text.replace(/\s+/g, " ").trim(),
      });
    ts.forEachChild(node, visiter);
  };
  visiter(arbre);
  return trouves;
}

function* fichiers(dossier: string): Generator<string> {
  for (const name of readdirSync(dossier)) {
    if (name === "node_modules") continue;
    const path = join(dossier, name);
    if (statSync(path).isDirectory()) yield* fichiers(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

const TEXTES = [...fichiers(APP), ...fichiers(SHARED)].flatMap((path) =>
  textesFrancais(readFileSync(path, "utf8"), relative(REPO, path)),
);

/** #881 : tout ce que `shared/` écrit et qui n'est ni un identifiant, ni de l'anglais. */
const CHAINES_PARTAGEES = [...fichiers(SHARED)].flatMap((path) =>
  chaines(readFileSync(path, "utf8"), relative(REPO, path)),
);

/** Le français du catalogue des messages, un texte par code, quelle que soit l'écriture de l'entrée. */
const CATALOGUE = personMessageSamples().map(({ code, fr }) => ({
  lieu: `shared/person-messages.ts, ${code}`,
  text: fr,
}));

/** Tout le texte relevé, chacun avec l'endroit où le corriger. */
const RELEVE = [
  ...TEXTES.map(({ file, line, text }) => ({ lieu: `${file}:${line}`, text })),
  ...CHAINES_PARTAGEES.map(({ file, line, text }) => ({
    lieu: `${file}:${line}`,
    text,
  })),
  ...CATALOGUE,
];

describe("le côté français de t() et des tables de mots suit le glossaire (#197, #602)", () => {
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

  test("le relevé lit aussi les tables françaises, leurs valeurs et jamais leurs clés (#602)", () => {
    expect(
      textesFrancais(
        [
          'const MOTS_FR = { "plugin.added": "Ajouter un plugin" };',
          'const PHRASES_FR = new Map([["Asking a plugin", "Demande à un connecteur"]]);',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source à relire, pas un gabarit.
          "const FRENCH = { key: (w) => `${w.sujet} a refusé l'e-mail` } as const;",
          'const NOM_FR = "Plugins";',
          'const ANGLAIS = { "plugin.added": "Add a plugin" };',
          'const AND = { en: "plugin", fr: "connecteur" };',
        ].join("\n"),
        "exemple.ts",
      ),
    ).toEqual([
      { file: "exemple.ts", line: 1, text: "Ajouter un plugin" },
      { file: "exemple.ts", line: 2, text: "Demande à un connecteur" },
      { file: "exemple.ts", line: 3, text: "… a refusé l'e-mail" },
      { file: "exemple.ts", line: 4, text: "Plugins" },
      { file: "exemple.ts", line: 6, text: "connecteur" },
    ]);
    // Les tables de `shared/` que lit l'interface en français.
    const lus = (fichier: string) =>
      TEXTES.filter(({ file }) => file === fichier).map(({ text }) => text);
    expect(lus("shared/tool-name-fr.ts")).toContain("A ouvert la page");
    expect(lus("shared/tool-name-fr.ts")).toContain("Tâches programmées");
    expect(lus("shared/audit-words-fr.ts")).toContain(
      "Modifier les actions d'un collègue IA dans une application",
    );
  });

  test("le relevé lit le français de chaque code du catalogue, refus d'un PDF compris (#602)", () => {
    expect(CATALOGUE.map(({ lieu }) => lieu)).toEqual(
      PERSON_MESSAGE_CODES.map((code) => `shared/person-messages.ts, ${code}`),
    );
    // Écrit par l'aide `pdf(fr, en, params)`, que l'arbre syntaxique ne lit pas.
    const pdf = RELEVE.find(
      ({ lieu }) =>
        lieu === "shared/person-messages.ts, attachment.pdf_too_large",
    );
    expect(pdf?.text).toContain("pour un PDF");
  });

  test("dans shared/, un mot écarté est relevé quelle que soit la forme du texte (#881)", () => {
    const fautives = [
      'const a = fr ? "Ajouter un plugin" : "Add an app";',
      'const b = language === "fr" ? "Plugins" : "Apps";',
      'const c = language !== "en" ? "Votre connecteur" : "Your app";',
      'function d() { if (language === "fr") return "Envoyer l\'e-mail"; return "Send"; }',
      'function eFr() { return "Un connecteur"; }',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source à relire, pas un gabarit.
      "const f = (nom) => `${nom} : connecteur retiré`;",
      'switch (x) { case 1: g("aujourd’hui"); }',
      'const h = language === "fr" && "Le plugin";',
    ];
    for (const source of fautives) {
      const lus = chaines(source, "exemple.ts");
      expect(
        lus.some(({ text }) => REGLES.some(({ motif }) => motif.test(text))),
        source,
      ).toBe(true);
    }
    // Un identifiant, une phrase anglaise et une valeur `en` ne sont pas du français.
    const excusees = [
      'record("plugin.grants_changed");',
      'open("/admin/plugins");',
      'const a = "Nobody with that email has signed in to this deployment yet.";',
      'const b = { en: "Plugins", fr: "Applications" };',
    ];
    for (const source of excusees)
      expect(
        chaines(source, "exemple.ts").filter(({ text }) =>
          REGLES.some(({ motif }) => motif.test(text)),
        ),
        source,
      ).toEqual([]);
    // Les formes que le relevé par arbre ne voyait pas, dans les vrais fichiers.
    const lus = new Set(CHAINES_PARTAGEES.map(({ text }) => text));
    expect(lus.has("Destination non vérifiée")).toBe(true);
    expect(lus.has("Ajouter des lignes")).toBe(true);
    expect(lus.has("Peut-être exécuté.")).toBe(true);
  });

  for (const regle of REGLES) {
    test(`ni « ${regle.ecarte} » : ${regle.remplace}`, () => {
      const fautes = RELEVE.filter(({ text }) => regle.motif.test(text)).map(
        ({ lieu, text }) => `${lieu} « ${text} »`,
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
