// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import ts from "typescript";

/**
 * Garde-fou de la spec 10 (§5, #185, #193) : rien de ce qui est servi ne mène à
 * `github.com/CopilotKit`, et, hors de l'app, rien ne dit « OpenBot ».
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
 * « OpenBot » (#193, spec 10 §6) : refusé dans les mêmes textes, sauf dans `app/src`, où
 * `app/tests/product-name.test.ts` le compte déjà, et dans `extension/src`, qui suit l'issue 4 de la
 * spec (#194). Le mot, sensible à la casse : `openbot-` dans un identifiant ou une clé n'est pas
 * le nom du produit. Une phrase qu'une personne lit cite `productName()` ou dit « ce déploiement » ;
 * une ligne de journal nomme le logiciel par `DEFAULT_PRODUCT_NAME`. Chaque exception de
 * `OPENBOT_KEPT` porte sa raison et doit encore trouver son texte.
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

const OPENBOT = /OpenBot/;
/** Lus pour « OpenBot » : tous les dossiers, sauf ceux qui ont leur propre décompte ou leur issue. */
const OPENBOT_ROOTS = ROOTS.filter(
  (root) => root !== "app/src" && root !== "extension/src",
);

/**
 * Ce qui dit encore « OpenBot », et pourquoi. Une exception couvre chaque texte du fichier qui
 * contient `text` ; une exception qui ne couvre plus rien fait échouer le test, pour être retirée.
 */
const OPENBOT_KEPT: { file: string; text: string; why: string }[] = [
  {
    file: "shared/harnesses.ts",
    text: "OpenBot",
    why: "L'ancien nom d'un harnais : il reconnaît les sous-titres « Powered by OpenBot » d'avant #24 pour les réécrire au démarrage.",
  },
  {
    file: "shared/approval-outcomes.ts",
    text: "on the Bot's page in OpenBot",
    why: "La phrase d'avant #24, gardée comme clé de traduction des résultats déjà enregistrés ; jamais envoyée.",
  },
  {
    file: "server/src/copilot.ts",
    text: "OpenBot ",
    why: "Les anciennes descriptions du contexte Mastra, réservées (`FORMER_MASTRA_CONTEXT_DESCRIPTIONS`) pour qu'une conversation ancienne ne les réinjecte pas ; jamais envoyées.",
  },
  {
    file: "server/src/memory/tools.ts",
    text: "OpenBot personal memory",
    why: "L'ancienne description du contexte de la mémoire personnelle, retirée d'une conversation qui la rejoue ; jamais envoyée.",
  },
  {
    file: "server/src/tenant-package.ts",
    text: "OpenBot asks the person",
    why: "Une consigne livrée par l'amont, reconnue mot pour mot pour passer un Assistant personnel ancien à la consigne du paquet ; jamais envoyée.",
  },
  {
    file: "server/src/plugins/composio-client/model.ts",
    text: "(OpenBot)",
    why: "Le suffixe qui reconnaît chez Composio les configurations créées par ce déploiement : le changer ferait oublier celles qui existent. Lu par l'exploitant dans la console de Composio.",
  },
  {
    file: "server/src/host-access/routes.ts",
    text: "OpenBot Desktop",
    why: "Code de l'application de bureau, retiré par #199 (spec 09, issue 4).",
  },
  {
    file: "server/src/host-access/tools.ts",
    text: "OpenBot Desktop",
    why: "Code de l'application de bureau, retiré par #199 (spec 09, issue 4).",
  },
  {
    file: "shared/desktop-updates.ts",
    text: "OpenBot",
    why: "Les mises à jour de l'application de bureau, retirées avec elle par #199 (spec 09, issue 4).",
  },
  {
    file: "agent-computer/src/real-browser.ts",
    text: "OpenBot Desktop",
    why: "Le navigateur de la personne sur son bureau, servi par l'application de bureau, retiré par #199 (spec 09, issue 4).",
  },
  {
    file: "shared/recorder-disclosure.ts",
    text: "OpenBot",
    why: "Ce que l'extension Recorder montre avant d'enregistrer : réécrit en français, au nom du produit, avec l'extension (#194, spec 10 §7).",
  },
];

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

/** Chaque texte d'un script qui dit `word`, sous la forme `fichier:ligne  texte`. */
function scriptText(path: string, word: RegExp = UPSTREAM): string[] {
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
    if (said !== null && word.test(said)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(`${relative(REPO, path)}:${line + 1}  ${said.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Chaque ligne d'un fichier servi tel quel qui dit `word`. */
function servedText(path: string, word: RegExp = UPSTREAM): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, at) =>
      word.test(line)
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

/** Chaque texte qui dit « OpenBot » hors de l'app et de l'extension. */
function saysOpenBot(): string[] {
  return OPENBOT_ROOTS.flatMap(scanned).flatMap((path) =>
    SCRIPT.test(path) ? scriptText(path, OPENBOT) : servedText(path, OPENBOT),
  );
}

const keptFor = (hit: string) =>
  OPENBOT_KEPT.find(
    (kept) =>
      hit.startsWith(`${kept.file}:`) &&
      hit.replace(/^[^:]+:\d+ {2}/, "").includes(kept.text),
  );

test("hors de l'app et de l'extension, rien ne dit « OpenBot », sauf les exceptions motivées", () => {
  expect(saysOpenBot().filter((hit) => !keptFor(hit))).toEqual([]);
});

test("chaque exception à « OpenBot » a sa raison et couvre encore un texte", () => {
  const hits = saysOpenBot();
  expect(
    OPENBOT_KEPT.filter(
      (kept) =>
        kept.why.trim().length < 20 ||
        !hits.some((hit) => keptFor(hit) === kept),
    ).map((kept) => `${kept.file}  ${kept.text}`),
  ).toEqual([]);
});

test("le garde-fou trouve « OpenBot » dans une chaîne, un gabarit et un journal, pas ailleurs", () => {
  const fixtures = join(import.meta.dir, "fixtures", "openbot-name");
  expect(
    scriptText(join(fixtures, "shown.ts"), OPENBOT).map((hit) =>
      hit.replace(/^[^:]+:\d+ {2}/, ""),
    ),
  ).toEqual([
    "This browser is no longer connected to OpenBot.",
    "Quit OpenBot, open it",
    "OpenBot server listening on",
  ]);
  expect(scriptText(join(fixtures, "not-shown.ts"), OPENBOT)).toEqual([]);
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
