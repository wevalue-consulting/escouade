// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import ts from "typescript";

/**
 * Garde-fou de la spec 10 (§5, #185) : rien de ce qui est servi ne mène à `github.com/CopilotKit`.
 *
 * Ces liens menaient à la documentation anglaise de l'amont, pour un produit configuré autrement,
 * vers des ancres absentes du fork. Une aide nomme désormais une page et une section de la
 * documentation d'Escouade (`shared/guide.ts`), et ce test refuse qu'un lien vers l'amont revienne.
 *
 * Sont lus, dans le code de l'app, du serveur, de `shared`, du worker, des ordinateurs, du collègue
 * IA, du superviseur et de l'extension :
 * - les textes des scripts, par leur arbre syntaxique : chaînes, gabarits, texte et attributs JSX,
 *   appels de journal compris (contrairement au garde-fou d'Intelligence) ;
 * - les autres fichiers servis (HTML, CSS, JSON, SVG), en entier ;
 * - les scripts Python (`shared/*.py`), en entier eux aussi, commentaires compris (#248).
 * Ne sont pas lus : les commentaires des scripts JavaScript et TypeScript, les identifiants, les
 * tests et leurs données, la documentation (`*.md`), `docs/` et `charts/`.
 *
 * Une adresse assemblée (`"https://github.com/" + org`, gabarit dont une part est une variable) ou
 * écrite dans une expression régulière n'est pas reconstituée : il faudrait évaluer le code (#248).
 *
 * Sans distinction de casse, et sans exception en v1. Les mentions d'origine et de licence
 * (`LICENSES/MIT-OpenBot.txt`, `FORK.md`, `NOTICE`, `README.md`) sont hors de ces dossiers et ne se
 * retirent jamais.
 *
 * Au pilote (spec 10, §5), ce garde-fou refusera aussi « OpenBot » hors de `app/src`, avec ses
 * exceptions motivées.
 */
const REPO = join(import.meta.dir, "..");

const ROOTS = [
  "app/src",
  "server/src",
  "shared",
  "worker/src",
  "agent-computer/src",
  "agent-bot/src",
  "supervisor/src",
  "extension/src",
] as const;

const UPSTREAM = /github\.com\/copilotkit/i;

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
/**
 * Lus en entier : ce qu'un navigateur charge tel quel, et les scripts Python (`shared/*.py`, #248),
 * que l'analyseur de TypeScript ne lit pas. Leurs commentaires comptent donc aussi.
 */
const WHOLE = new Set([
  ".html",
  ".css",
  ".json",
  ".svg",
  ".webmanifest",
  ".py",
]);
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "target",
  "tests",
  "fixtures",
]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function* files(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEST_FILE.test(name)) continue;
    else if (SCRIPT.test(name) || WHOLE.has(extname(name))) yield path;
  }
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Chaque texte d'un script qui mène à l'amont, sous la forme `fichier:ligne  texte`. */
function scriptText(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path),
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const said =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
        ? node.text
        : null;
    if (said !== null && UPSTREAM.test(said)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(`${relative(REPO, path)}:${line + 1}  ${said.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Chaque ligne d'un fichier servi tel quel qui mène à l'amont. */
function servedText(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, at) =>
      UPSTREAM.test(line)
        ? [`${relative(REPO, path)}:${at + 1}  ${line.trim()}`]
        : [],
    );
}

function scanned(root: string): string[] {
  return [...files(join(REPO, root))];
}

test("rien de ce qui est servi ne mène à github.com/CopilotKit", () => {
  const found = ROOTS.flatMap(scanned).flatMap((path) =>
    SCRIPT.test(path) ? scriptText(path) : servedText(path),
  );
  expect(found).toEqual([]);
});

test("chaque dossier lu existe et contient des scripts", () => {
  // Un dossier renommé ne serait plus lu, et le garde-fou passerait sans rien lire.
  expect(
    ROOTS.map((root) => ({
      root,
      scripts: scanned(root).filter((path) => SCRIPT.test(path)).length > 0,
    })),
  ).toEqual(ROOTS.map((root) => ({ root, scripts: true })));
});

test("le garde-fou trouve ce qu'il cherche, et passe les commentaires", () => {
  // Un garde-fou qui ne trouve rien passe tous les arbres : ces textes-là doivent être trouvés.
  const fixtures = join(import.meta.dir, "fixtures", "copilotkit-links");
  const found = scriptText(join(fixtures, "shown.tsx")).map((hit) =>
    hit.replace(/^[^:]+:\d+ {2}/, ""),
  );
  expect(found).toEqual([
    "https://github.com/copilotkit/openbot#quick-start",
    "https://github.com/CopilotKit/OpenBot/blob/",
    "Voir https://github.com/CopilotKit/OpenBot/issues",
    "https://GITHUB.com/CopilotKit/OpenBot/issues/new/choose",
    "Voir github.com/CopilotKit/OpenBot",
  ]);
  expect(scriptText(join(fixtures, "not-shown.ts"))).toEqual([]);
});

test("les scripts Python de shared sont lus, en entier", () => {
  // #248 : `shared/*.py` n'était pas lu. Il l'est en entier, commentaires compris.
  expect(scanned("shared").map((path) => relative(REPO, path))).toContain(
    "shared/model_providers.py",
  );
  const fixture = join(import.meta.dir, "fixtures", "copilotkit-links");
  expect(
    servedText(join(fixture, "shown.py")).map((hit) =>
      hit.replace(/^[^:]+:\d+ {2}/, ""),
    ),
  ).toEqual([
    'DOCS = "https://github.com/CopilotKit/OpenBot#quick-start"',
    "# Voir github.com/copilotkit/openbot",
  ]);
});
