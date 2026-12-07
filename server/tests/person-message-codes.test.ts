// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isPersonMessageCode } from "@openbot/shared/person-messages";
import ts from "typescript";

/**
 * Escouade (#187, spec 11 §3) : chaque réponse d'erreur des fichiers couverts porte un code du
 * catalogue (`shared/person-messages.ts`), que l'application dit dans la langue de l'interface.
 *
 * Lu par l'arbre syntaxique, comme `tests/no-intelligence-in-user-copy.test.ts` : chaque appel
 * `….json(…)` dont le premier argument est un objet écrit sur place, avec une clé `error`, échoue ;
 * l'objet passe par `personError(code, params)`, `invalidRequest(phrase)` ou `pdfRefusalError`. Un
 * `personError` dont le code est écrit en toutes lettres doit le trouver au catalogue ; pour un code
 * calculé, le type de `personError` l'exige déjà.
 *
 * La liste des fichiers couverts grandit, elle ne rétrécit pas : le reste du serveur suit (#196).
 * Un dossier couvre chacun de ses fichiers `.ts`, y compris ceux qu'on y ajoutera.
 *
 * Limite connue : seul un objet écrit sur place dans `.json(…)` est relevé. Un corps construit dans
 * une variable, ou une réponse `new Response(JSON.stringify(…))`, échappe au test ; il n'y en a
 * aucun aujourd'hui dans ces dossiers (#196, suite).
 */
const COVERED_DIRECTORIES = [
  "src/dictation",
  "src/channels",
  "src/routing",
] as const;

const SERVER = join(import.meta.dir, "..");

const COVERED = COVERED_DIRECTORIES.flatMap((directory) =>
  readdirSync(join(SERVER, directory), { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => `${directory}/${name}`),
).sort();

function source(path: string): ts.SourceFile {
  return ts.createSourceFile(
    path,
    readFileSync(join(SERVER, path), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

function where(file: ts.SourceFile, node: ts.Node): string {
  const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
  return `${file.fileName}:${line + 1}`;
}

function hasErrorKey(node: ts.ObjectLiteralExpression): boolean {
  return node.properties.some(
    (property) =>
      (ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)) &&
      property.name.getText() === "error",
  );
}

/** Les réponses d'erreur écrites sur place, et les codes en toutes lettres absents du catalogue. */
function findings(path: string): { bare: string[]; unknown: string[] } {
  const file = source(path);
  const bare: string[] = [];
  const unknown: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const [first] = node.arguments;
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "json" &&
        first &&
        ts.isObjectLiteralExpression(first) &&
        hasErrorKey(first)
      ) {
        bare.push(`${where(file, node)}  ${first.getText()}`);
      }
      if (
        ts.isIdentifier(callee) &&
        callee.text === "personError" &&
        first &&
        ts.isStringLiteralLike(first) &&
        !isPersonMessageCode(first.text)
      ) {
        unknown.push(`${where(file, node)}  ${first.text}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { bare, unknown };
}

describe("les réponses d'erreur des fichiers couverts", () => {
  test("les fichiers couverts comprennent la dictée, les pièces jointes, les conversations et le routage", () => {
    for (const path of [
      "src/dictation/routes.ts",
      "src/channels/attachments.ts",
      "src/channels/routes.ts",
      "src/channels/group.ts",
      "src/channels/model-choice.ts",
      "src/channels/thread-routes.ts",
      "src/routing/routes.ts",
    ])
      expect(COVERED).toContain(path);
  });

  for (const path of COVERED) {
    test(`${path} : chaque { error } porte un code du catalogue`, () => {
      const { bare, unknown } = findings(path);
      expect(bare).toEqual([]);
      expect(unknown).toEqual([]);
    });
  }

  test("le test voit bien une réponse écrite sur place", () => {
    // Garde du garde : un fichier qui en contient une doit être relevé.
    const file = ts.createSourceFile(
      "exemple.ts",
      'context.json({ error: "Nope." }, 400); context.json(personError("nope.unknown"));',
      ts.ScriptTarget.Latest,
      true,
    );
    let bare = 0;
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "json" &&
        node.arguments[0] &&
        ts.isObjectLiteralExpression(node.arguments[0]) &&
        hasErrorKey(node.arguments[0])
      )
        bare++;
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(bare).toBe(1);
    expect(isPersonMessageCode("nope.unknown")).toBe(false);
    expect(isPersonMessageCode("dictation.no_speech")).toBe(true);
  });
});
