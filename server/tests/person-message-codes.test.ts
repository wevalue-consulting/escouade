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
 * `….json(…)`, ou `json(…)` d'une aide locale comme celle de `auth/organization.ts`, dont le premier
 * argument est un objet écrit sur place, avec une clé `error`, échoue ; l'objet passe par
 * `personError(code, params)`, `invalidRequest(phrase)`, `failedRequest(phrase)` ou
 * `pdfRefusalError`. Un `personError` dont le code est écrit en toutes lettres doit le trouver au
 * catalogue ; pour un code calculé, le type de `personError` l'exige déjà.
 *
 * La liste des fichiers couverts grandit, elle ne rétrécit pas : le reste du serveur suit (#196).
 * Un dossier couvre chacun de ses fichiers `.ts`, y compris ceux qu'on y ajoutera.
 *
 * Limite connue : seul un objet écrit sur place dans `json(…)` est relevé. Un corps construit dans
 * une variable, ou une réponse `new Response(JSON.stringify(…))`, échappe au test ; il n'y en a
 * aucun aujourd'hui dans ces dossiers (#196, suite).
 *
 * Troisième part de #196 : la connexion, les comptes reliés et les validations, avec leurs
 * assistants (zones sensibles).
 */
const COVERED_DIRECTORIES = [
  "src/dictation",
  "src/channels",
  "src/routing",
  "src/auth",
  "src/identity",
  "src/approvals",
  // Escouade (#97) : l'écran Catalogue et l'installation d'une fiche.
  "src/catalogue",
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

/** `….json(…)`, ou `json(…)` : une réponse JSON, par Hono, `Response` ou une aide locale. */
function isJsonCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  return (
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "json") ||
    (ts.isIdentifier(callee) && callee.text === "json")
  );
}

/** Une réponse d'erreur écrite sur place : un objet avec une clé `error`, en premier argument. */
function isBareError(node: ts.CallExpression): boolean {
  const [first] = node.arguments;
  return Boolean(
    isJsonCall(node) &&
      first &&
      ts.isObjectLiteralExpression(first) &&
      hasErrorKey(first),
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
      if (isBareError(node)) {
        bare.push(`${where(file, node)}  ${first?.getText()}`);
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

  test("les fichiers couverts comprennent la connexion, les comptes reliés et les validations (#196)", () => {
    for (const path of [
      "src/auth/guards.ts",
      "src/auth/dev-actor.ts",
      "src/auth/organization.ts",
      "src/identity/routes.ts",
      "src/approvals/routes.ts",
      "src/approvals/rule-translate.ts",
      "src/approvals/reviewer-guidance.ts",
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
      [
        'context.json({ error: "Nope." }, 400);',
        'context.json(personError("nope.unknown"));',
        // Escouade (#196) : l'aide locale `json(…)` de `auth/organization.ts`, et `Response.json`.
        'json({ error: "Origin refused." }, 403);',
        'Response.json({ error: "Nope." }, { status: 503 });',
        "json({ ticket });",
        'json({ ...personError("auth.sign_in_required"), connection: "organization" }, 401);',
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true,
    );
    let bare = 0;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && isBareError(node)) bare++;
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(bare).toBe(3);
    expect(isPersonMessageCode("nope.unknown")).toBe(false);
    expect(isPersonMessageCode("dictation.no_speech")).toBe(true);
  });
});
