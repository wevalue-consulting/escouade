// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { defaultTranslations, Streamdown } from "streamdown";
import { setLocale } from "../src/lib/i18n";
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "../src/lib/markdown";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : les tableaux et le code d'une réponse.
 *
 * - Un bloc de texte brut (sans langage, ou ```text) n'a ni l'étiquette « text » ni de numéros de
 *   ligne ; un bloc dans un langage garde les deux.
 * - Les boutons que Streamdown dessine parlent la langue de l'interface (« Copier le code »).
 * - Un seul cadre : la carte de Streamdown autour du cadre du tableau ou du code perd sa bordure, son
 *   fond et sa marge (`styles.css`). happy-dom n'applique pas la feuille : ce test lit la règle.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A reply, drawn and settled: the code block's body loads on its own (`lazy`). */
async function reply(markdown: string) {
  const view = render(
    <Streamdown
      components={markdownComponents}
      mode="static"
      rehypePlugins={markdownRehypePlugins}
      remarkPlugins={replyRemarkPlugins}
      translations={markdownTranslations()}
    >
      {markdown}
    </Streamdown>,
  );
  await settleReactWork();
  return view;
}

const LETTRE = [
  "Objet : pièces complémentaires",
  "Madame, Monsieur,",
  "Nous accusons réception de votre demande.",
].join("\n");

const block = (view: ReturnType<typeof render>) => {
  const found = view.container.querySelector('[data-streamdown="code-block"]');
  if (!found) throw new Error("No code block");
  return found;
};
const label = (view: ReturnType<typeof render>) =>
  block(view)
    .querySelector('[data-streamdown="code-block-header"]')
    ?.textContent?.trim();
/** Streamdown numbers the lines through a CSS counter it resets on the `code` element. */
const numbered = (view: ReturnType<typeof render>) =>
  (block(view).querySelector("code")?.className ?? "").includes(
    "[counter-reset:line]",
  );

for (const fence of ["```text", "```", "```txt", "```plaintext"]) {
  test(`a block written ${fence} reads as text: no "text" label, no line numbers`, async () => {
    const view = await reply(
      `Voici le modèle :\n\n${fence}\n${LETTRE}\n\`\`\``,
    );

    expect(label(view)).toBe("");
    expect(numbered(view)).toBe(false);
    // The words are all there, line for line.
    expect(block(view).textContent).toContain("Madame, Monsieur,");
  });
}

test("a block in a language keeps its label and its line numbers", async () => {
  const view = await reply("```ts\nconst a = 1;\nconst b = 2;\n```");

  expect(label(view)).toBe("ts");
  expect(numbered(view)).toBe(true);
});

test("a text block keeps its copy and download buttons", async () => {
  const view = await reply(`\`\`\`text\n${LETTRE}\n\`\`\``);

  expect(
    block(view).querySelector('[data-streamdown="code-block-copy-button"]'),
  ).not.toBeNull();
  expect(
    block(view).querySelector('[data-streamdown="code-block-download-button"]'),
  ).not.toBeNull();
});

test("the buttons Streamdown draws speak French in a French interface", async () => {
  setLocale("fr");
  const view = await reply(`\`\`\`text\n${LETTRE}\n\`\`\``);

  const copy = block(view).querySelector(
    '[data-streamdown="code-block-copy-button"]',
  );
  expect(copy?.getAttribute("aria-label")).toBe("Copier le code");
  expect(markdownTranslations().copyTable).toBe("Copier le tableau");
});

test("in English the buttons keep Streamdown's own words, and one object per language", () => {
  expect(markdownTranslations()).toEqual(defaultTranslations);
  expect(markdownTranslations()).toBe(markdownTranslations());
});

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test("every Streamdown in the interface is given the interface's words", () => {
  const sources = filesUnder(join(import.meta.dir, "..", "src")).filter(
    (path) => path.endsWith(".tsx"),
  );
  const missing: string[] = [];
  let seen = 0;
  for (const path of sources) {
    const text = readFileSync(path, "utf8");
    // An element, opened on its own line and closed: not the name in a comment.
    for (const match of text.matchAll(/<Streamdown\s[\s\S]*?<\/Streamdown>/g)) {
      seen += 1;
      if (!match[0].includes("translations={markdownTranslations()}"))
        missing.push(path);
    }
  }
  expect(seen).toBeGreaterThanOrEqual(9);
  expect(missing).toEqual([]);
});

test("one frame: Streamdown's card around a table, a code block or a diagram loses its border, fill and padding", () => {
  const css = readFileSync(
    join(import.meta.dir, "..", "src", "styles.css"),
    "utf8",
  );
  const rule = css.match(
    /\[data-streamdown="code-block"\],\s*\[data-streamdown="mermaid-block"\],\s*\[data-streamdown="table-wrapper"\]:not\(\s*\[data-streamdown="table-fullscreen"\] > \*\s*\) \{([^}]*)\}/,
  );
  expect(rule).not.toBeNull();
  const body = rule?.[1] ?? "";
  expect(body).toContain("border-width: 0;");
  expect(body).toContain("background-color: transparent;");
  expect(body).toContain("padding: 0;");
  // The frame that stays is the content's own: its rule is not touched.
  expect(css).not.toMatch(/\[data-streamdown="code-block-body"\]\s*\{/);
});
