import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Guard: what Settings > This computer says about the parts of OpenBot is in plain words. A tester
 * waited minutes on "Preparing the engine machine" and could not tell whether setup was stuck, and
 * a failure read "The back end's disk is nearly full. Podman has…". The log keeps the technical
 * parts; the screen says what happened and what to do.
 *
 * OpenBot Desktop's window and native side were held to the same until Escouade dropped the
 * desktop app; This computer (`THIS_COMPUTER`) is what is left of it in the app.
 *
 * Read are the screen's sentences (string literals, template text and JSX text with a space in
 * them, so identifiers and command names are not). Not read: comments, tests, log calls and Copy
 * diagnostics (`SUPPORT`), which are the log's.
 */
const REPO = join(import.meta.dir, "..");

const TECHNICAL: RegExp[] = [
  /Podman/,
  /\bWSL\b/,
  /Windows Subsystem for Linux/,
  /engine machine/i,
  /\bengines?\b/i,
  /back[ -]?end/i,
  /front[ -]?end/i,
  /\bk3[sd]\b/i,
  /\bHelm\b/,
  /\bkubectl\b/,
  /\bCLI\b/,
  /\bCompose\b/,
  /\bcontainers?\b/i,
  /\brootful\b/,
  /\bcluster\b/i,
];

/**
 * Where a word stays: the person has to act in the product it names, or it is never shown. Each
 * entry must still be needed, so one that goes stale is removed rather than kept as a hole.
 */
const ALLOWED: { file: string; word: RegExp; why: string }[] = [];

/** Settings > This computer, and the names and messages it shows. */
const THIS_COMPUTER = [
  "app/src/routes/_authed/settings/this-computer.tsx",
  "app/src/lib/desktop/part-names.ts",
  "app/src/lib/desktop/mutations.ts",
  "app/src/lib/desktop/queries.ts",
];

/**
 * What goes to support and never to the screen: Copy diagnostics, in the Status window and on This
 * computer, which names the engine, the back end's stack and Docker's containers for whoever is
 * troubleshooting.
 */
const SUPPORT = /^diagnostics$/;

const LOGGING = /^(console\.\w+|log|logger\.\w+|this\.log|options\.log)$/;

function logged(node: ts.Node): boolean {
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isCallExpression(at) && LOGGING.test(at.expression.getText()))
      return true;
    if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return true;
    if (ts.isFunctionDeclaration(at) && SUPPORT.test(at.name?.text ?? ""))
      return true;
  }
  return false;
}

type Said = { file: string; line: number; text: string };

/** The window's sentences: text with a space in it, so not an identifier or a command name. */
function windowSentences(path: string): Said[] {
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Said[] = [];
  const visit = (node: ts.Node) => {
    const said =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
        ? node.text.trim()
        : null;
    if (said && /\s/.test(said) && !logged(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push({ file: relative(REPO, path), line: line + 1, text: said });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sentences(): Said[] {
  return THIS_COMPUTER.map((path) => join(REPO, path)).flatMap(windowSentences);
}

function technical(said: Said): string[] {
  return TECHNICAL.filter((word) => word.test(said.text))
    .filter(
      (word) =>
        !ALLOWED.some(
          (allowed) =>
            allowed.file === said.file &&
            allowed.word.test(said.text.match(word)?.[0] ?? ""),
        ),
    )
    .map(
      (word) =>
        `${said.file}:${said.line}  ${said.text.match(word)?.[0]}  in: ${said.text}`,
    );
}

test("what This computer says is plain words", () => {
  expect(sentences().flatMap(technical)).toEqual([]);
});

/**
 * The company alone. Product copy says OpenBot, and OpenBot by CopilotKit where the company has to
 * be named (see .claude/skills/openbot-copy). An address is not read: `github.com/CopilotKit/...`.
 */
const COMPANY_ALONE = /(?<!OpenBot\s+by\s+)(?<![\w/.-])CopilotKit(?![\w/-])/;

test("This computer says OpenBot, or OpenBot by CopilotKit, never CopilotKit alone", () => {
  expect(
    sentences()
      .filter((said) => COMPANY_ALONE.test(said.text))
      .map((said) => `${said.file}:${said.line}  ${said.text}`),
  ).toEqual([]);
});

test("every word kept for the person to act in is still needed", () => {
  const all = sentences();
  for (const allowed of ALLOWED)
    expect({
      file: allowed.file,
      used: all.some(
        (said) => said.file === allowed.file && allowed.word.test(said.text),
      ),
    }).toEqual({ file: allowed.file, used: true });
});
