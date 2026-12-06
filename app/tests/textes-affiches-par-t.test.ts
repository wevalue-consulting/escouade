// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Escouade (#188, spec 11 §3) : aucun texte affiché dans `app/src` n'échappe à `t(fr, en)`.
 *
 * Le test lit chaque fichier de l'application par l'arbre syntaxique et relève ce qu'une personne lit
 * tel qu'il est écrit, hors de tout appel :
 * - le texte JSX, et les chaînes posées directement dans une expression JSX (`{nom ?? "Personne"}`) ;
 * - les attributs lus par une personne ou un lecteur d'écran : `aria-label`, `title`, `placeholder`,
 *   `alt` ;
 * - la clé `fallback`, la phrase qu'un appel à `client` montre quand le serveur n'en envoie pas.
 *
 * Une chaîne passée à une fonction n'est pas relevée : `t()` en est une, et une autre fonction qui
 * fabrique un texte se lit à part. Un texte sans lettre (« · », « % », « @ ») non plus.
 *
 * Sont admis sans exception écrite, chacun pour sa raison :
 * - les deux branches d'un `locale() === "en" ? … : …` : c'est une traduction, écrite en JSX parce
 *   qu'elle contient du balisage (`<code>@</code>`) ;
 * - le contenu d'un élément `<style>` : du CSS, que personne ne lit.
 *
 * Hors du périmètre : `app/src/skins/`, les habillages de l'amont (OpenDots, OpenDuet, OpenFuse), en
 * anglais, que la spec 09 masque en v1 et retire ensuite (question 2). Le test échoue quand le dossier
 * a disparu, pour que l'exclusion parte avec lui.
 *
 * Le reste est dans `PAS_A_TRADUIRE`, avec sa raison : identifiants, marques, exemples de saisie. Une
 * exception porte le texte exact relevé, pas un fragment, pour qu'une phrase anglaise ajoutée plus
 * tard dans le même fichier ne passe pas par elle ; et chacune doit encore correspondre, pour qu'une
 * exception devenue inutile soit retirée au lieu de rester un trou.
 */

const REPO = join(import.meta.dir, "..", "..");
const APP = join(REPO, "app", "src");
const HABILLAGES = join(APP, "skins");

const ATTRIBUTS_LUS = new Set(["aria-label", "title", "placeholder", "alt"]);
const LETTRE = /\p{L}/u;
const ENTITE = /&(?:[a-z]+|#\d+|#x[\da-f]+);/gi;

type Releve = { file: string; line: number; text: string };

/** Les morceaux de texte qu'une expression montre tels quels, hors de tout appel. */
function morceaux(node: ts.Expression, out: ts.Node[]): void {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    out.push(node);
  else if (ts.isTemplateExpression(node)) {
    out.push(node.head);
    for (const span of node.templateSpans) {
      morceaux(span.expression, out);
      out.push(span.literal);
    }
  } else if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    morceaux(node.expression, out);
  else if (ts.isConditionalExpression(node)) {
    morceaux(node.whenTrue, out);
    morceaux(node.whenFalse, out);
  } else if (ts.isBinaryExpression(node)) {
    const operateur = node.operatorToken.kind;
    if (
      operateur === ts.SyntaxKind.PlusToken ||
      operateur === ts.SyntaxKind.QuestionQuestionToken ||
      operateur === ts.SyntaxKind.BarBarToken
    ) {
      morceaux(node.left, out);
      morceaux(node.right, out);
    } else if (operateur === ts.SyntaxKind.AmpersandAmpersandToken)
      morceaux(node.right, out);
  }
}

/** `locale() === "en"`, `locale() !== "fr"` et leurs variantes. */
const CONDITION_DE_LANGUE =
  /^locale\(\)\s*[!=]==?\s*["'](?:en|fr)["']$|^["'](?:en|fr)["']\s*[!=]==?\s*locale\(\)$/;

/** Dans une branche d'un choix de langue, ou dans un `<style>`. */
function admis(node: ts.Node): boolean {
  let enfant: ts.Node = node;
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (
      ts.isConditionalExpression(at) &&
      enfant !== at.condition &&
      CONDITION_DE_LANGUE.test(at.condition.getText().trim())
    )
      return true;
    if (ts.isJsxElement(at) && at.openingElement.tagName.getText() === "style")
      return true;
    enfant = at;
  }
  return false;
}

/** Chaque texte affiché hors de `t()` dans une source. */
function releve(source: string, file: string): Releve[] {
  const arbre = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const trouves: Releve[] = [];
  const noter = (node: ts.Node, said: string) => {
    const text = said.replace(/\s+/g, " ").trim();
    if (!LETTRE.test(text.replace(ENTITE, "")) || admis(node)) return;
    const line =
      arbre.getLineAndCharacterOfPosition(node.getStart(arbre)).line + 1;
    trouves.push({ file, line, text });
  };
  const noterExpression = (expression: ts.Expression) => {
    const out: ts.Node[] = [];
    morceaux(expression, out);
    for (const morceau of out)
      noter(morceau, (morceau as ts.LiteralLikeNode).text);
  };
  const visiter = (node: ts.Node) => {
    if (ts.isJsxText(node)) noter(node, node.text);
    else if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    )
      noterExpression(node.expression);
    else if (
      ts.isJsxAttribute(node) &&
      ATTRIBUTS_LUS.has(node.name.getText()) &&
      node.initializer
    ) {
      if (ts.isStringLiteral(node.initializer))
        noter(node.initializer, node.initializer.text);
      else if (
        ts.isJsxExpression(node.initializer) &&
        node.initializer.expression
      )
        noterExpression(node.initializer.expression);
    } else if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === "fallback"
    )
      noterExpression(node.initializer);
    ts.forEachChild(node, visiter);
  };
  visiter(arbre);
  return trouves;
}

function* fichiers(dossier: string): Generator<string> {
  for (const name of readdirSync(dossier)) {
    const path = join(dossier, name);
    if (path === HABILLAGES) continue;
    if (statSync(path).isDirectory()) yield* fichiers(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

function releveDeLApplication(): Releve[] {
  return [...fichiers(APP)].flatMap((path) =>
    releve(readFileSync(path, "utf8"), relative(REPO, path)),
  );
}

/**
 * Ce qui n'a pas à passer par `t()`. Le texte est celui du relevé, exact (espaces réduites) ; la
 * raison dit pourquoi il est le même dans les deux langues.
 */
const PAS_A_TRADUIRE: { file: string; text: string; why: string }[] = [
  // Identifiants : ce que la personne tape ou copie tel quel, ou ce qu'un service lit.
  {
    file: "app/src/components/settings/linked-accounts.tsx",
    text: "link",
    why: "la commande à envoyer telle quelle au collègue IA (`link <code>`)",
  },
  {
    file: "app/src/components/settings/github-sources.tsx",
    text: "/api/events/github/",
    why: "une adresse, à copier dans GitHub",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "Authorization: Bearer",
    why: "l'en-tête HTTP à copier dans le service qui appelle",
  },
  {
    file: "app/src/components/agents/new-bot-sheet.tsx",
    text: "Authorization",
    why: "le nom de l'en-tête HTTP, dans un <code>",
  },
  {
    file: "app/src/components/agents/new-bot-sheet.tsx",
    text: "Bearer …",
    why: "exemple de saisie : la valeur de l'en-tête HTTP",
  },
  {
    file: "app/src/components/layout/openbot-version.tsx",
    text: "v",
    why: "le préfixe d'un numéro de version (v1.0.3)",
  },
  {
    file: "app/src/components/manage/computers-page.tsx",
    text: "COMPUTER_SUPERVISOR_URL",
    why: "une variable d'environnement, sur une page d'administration",
  },
  {
    file: "app/src/routes/_authed/admin/boundaries_.new.tsx",
    text: "key",
    why: "une propriété d'une action, dans le langage des règles",
  },
  {
    file: "app/src/routes/_authed/admin/boundaries_.new.tsx",
    text: 'tool.name == "computer_key" && key == "Enter"',
    why: "une expression du langage des règles",
  },
  {
    file: "app/src/components/responsibilities/new-responsibility-dialog.tsx",
    text: "issues.opened",
    why: "exemple de saisie : le nom d'un évènement GitHub",
  },
  {
    file: "app/src/routes/_authed/admin/playground.tsx",
    text: "refund_card",
    why: "exemple de saisie : le nom d'un outil",
  },
  // Marques.
  {
    file: "app/src/components/delivery/reaching-you.tsx",
    text: "Slack",
    why: "une marque",
  },
  {
    file: "app/src/components/delivery/reaching-you.tsx",
    text: "Microsoft Teams",
    why: "une marque",
  },
  {
    file: "app/src/components/manage/plugin-page.tsx",
    text: "Microsoft Entra",
    why: "une marque",
  },
  {
    file: "app/src/components/manage/new-credential-page.tsx",
    text: "Albert",
    why: "exemple de saisie : une marque",
  },
  // Exemples de saisie : une adresse, un domaine, un chemin, un code d'un service.
  {
    file: "app/src/components/what-if/action-chips.tsx",
    text: "www.linkedin.com",
    why: "exemple de saisie : un site",
  },
  {
    file: "app/src/components/what-if/action-chips.tsx",
    text: "rm -rf build",
    why: "exemple de saisie : une commande",
  },
  {
    file: "app/src/components/what-if/action-chips.tsx",
    text: "reports/q3.csv",
    why: "exemple de saisie : un chemin de fichier",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "T0123ABCD",
    why: "exemple de saisie : l'identifiant d'un espace Slack",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "eyes, rotating_light",
    why: "exemple de saisie : des noms d'émojis Slack",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "C0123ABCD",
    why: "exemple de saisie : l'identifiant d'un canal Slack",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "data.team.key",
    why: "exemple de saisie : un chemin dans un JSON",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "ENG",
    why: "exemple de saisie : la clé d'une équipe Linear",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    text: "ops@example.com, example.com",
    why: "exemple de saisie : des adresses et des domaines",
  },
  {
    file: "app/src/components/admin/controls/computer-sections.tsx",
    text: "example.com *.corp.example 10.0.0.0/8 443,5432",
    why: "exemple de saisie : des domaines, une plage d'adresses et des ports",
  },
  {
    file: "app/src/components/browser/teach-steps.tsx",
    text: "expenses.example.com/new",
    why: "l'adresse d'exemple dans le dessin d'un navigateur",
  },
  {
    file: "app/src/components/manage/new-credential-page.tsx",
    text: "production",
    why: "exemple de saisie : le nom d'un environnement, le même mot en français",
  },
  {
    file: "app/src/routes/_authed/admin/identity-providers.tsx",
    text: "acme-okta",
    why: "exemple de saisie : un identifiant",
  },
  {
    file: "app/src/routes/_authed/admin/identity-providers.tsx",
    text: "acme.com",
    why: "exemple de saisie : un domaine",
  },
  {
    file: "app/src/routes/_authed/admin/identity-providers.tsx",
    text: "https://acme.okta.com",
    why: "exemple de saisie : une adresse",
  },
  {
    file: "app/src/routes/_authed/admin/identity-providers.tsx",
    text: "https://acme.okta.com/app/.../sso/saml",
    why: "exemple de saisie : une adresse",
  },
  {
    file: "app/src/routes/_authed/admin/identity-providers.tsx",
    text: "<EntityDescriptor …>",
    why: "exemple de saisie : le début d'un document XML",
  },
  {
    file: "app/src/routes/_authed/admin/boundaries_.new.tsx",
    text: 'tool.name == "computer_click" && contains(element.name, "delete")',
    why: "exemple de saisie : une expression du langage des règles",
  },
  // Le même mot dans les deux langues.
  {
    file: "app/src/components/channels/chat-transcript.tsx",
    text: "via",
    why: "le même mot en français (« via Slack »)",
  },
];

const excepte = (trouve: Releve) =>
  PAS_A_TRADUIRE.some(
    (entry) => entry.file === trouve.file && entry.text === trouve.text,
  );

describe("textes affichés dans app/src", () => {
  test("aucun texte affiché hors de t(), hors exceptions motivées", () => {
    expect(
      releveDeLApplication()
        .filter((trouve) => !excepte(trouve))
        .map(({ file, line, text }) => `${file}:${line}  ${text}`),
    ).toEqual([]);
  });

  test("chaque exception correspond encore à un texte relevé", () => {
    const trouves = releveDeLApplication();
    expect(
      PAS_A_TRADUIRE.filter(
        (entry) =>
          !trouves.some(
            (trouve) =>
              trouve.file === entry.file && trouve.text === entry.text,
          ),
      ),
    ).toEqual([]);
  });

  test("le dossier des habillages exclus existe encore", () => {
    // Retiré (spec 09, issue 5) : retirer aussi son exclusion de `fichiers`.
    expect(existsSync(HABILLAGES)).toBe(true);
  });
});

describe("le relevé trouve ce qu'il cherche", () => {
  // Un relevé qui ne trouve rien laisse passer tout l'arbre : chaque sorte de texte doit être relevée.
  const exemple = [
    'import { locale, t } from "@/lib/i18n";',
    'import { client } from "@/lib/client";',
    "export function Exemple({ nom }: { nom: string }) {",
    "  return (",
    '    <div title="A title" aria-label={nom ? "A label" : t("Une étiquette", "A label")}>',
    "      Shown text",
    // Un gabarit dans un attribut ; coupé en deux pour que ce test ne contienne pas lui-même « ${ ».
    "      <input placeholder={`Type $" + "{nom}`} />",
    '      <img alt="A picture" />',
    '      {nom ?? "Nobody"}',
    '      {t("Traduit", "Translated")}',
    '      {locale() === "en" ? <>English branch</> : <>Branche française</>}',
    '      <style>{".x { color: red; }"}</style>',
    '      {" "} · {"%"} &nbsp;',
    "    </div>",
    "  );",
    "}",
    'client("/api/x", { fallback: "Couldn\'t load." });',
    'client("/api/y", { fallback: t("Échec.", "Failed.") });',
  ].join("\n");

  test("texte JSX, attributs lus, chaînes d'une expression JSX et fallback", () => {
    expect(releve(exemple, "exemple.tsx").map((trouve) => trouve.text)).toEqual(
      [
        "A title",
        "A label",
        "Shown text",
        "Type",
        "A picture",
        "Nobody",
        "Couldn't load.",
      ],
    );
  });

  test("ni t(), ni un choix de langue, ni un <style>, ni un texte sans lettre", () => {
    const trouves = releve(exemple, "exemple.tsx").map((trouve) => trouve.text);
    for (const texte of [
      "Une étiquette",
      "Traduit",
      "Translated",
      "English branch",
      "Branche française",
      ".x { color: red; }",
      "Échec.",
      "Failed.",
    ])
      expect(trouves).not.toContain(texte);
  });
});
