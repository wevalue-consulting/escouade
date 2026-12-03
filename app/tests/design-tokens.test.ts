import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * The default look is theme.css's own shadcn tokens, so a customer changes it in one place. Light
 * is `:root` and dark is `.dark`. Nothing else declares a token for the default look.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

/** Every custom property declared in a block whose selector list includes `selector`. */
function declared(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // The selector is what follows the previous statement, such as an `@import` or `@custom-variant`.
    const prelude = block[1].split(";").at(-1) ?? "";
    const heads = prelude.split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(token[1], token[2].trim());
    }
  }
  return tokens;
}

/** shadcn's theme tokens: the color pairs, the chart and sidebar sets, and the radius. */
const SHADCN_TOKEN =
  /^--((background|foreground|border|input|ring|radius)|(card|popover|primary|secondary|muted|accent|destructive)(-foreground)?|chart-[1-5]|sidebar(-(foreground|primary|primary-foreground|accent|accent-foreground|border|ring))?)$/;

const theme = read("../src/theme.css");
const THEMES = [
  ["light", declared(theme, ":root")],
  ["dark", declared(theme, ".dark")],
] as const;

describe("default look tokens", () => {
  test("every color dark mode sets, light mode sets too", () => {
    const [, light] = THEMES[0];
    const [, dark] = THEMES[1];
    expect([...dark.keys()].filter((token) => !light.has(token))).toEqual([]);
  });

  /*
   * Escouade : les couleurs du README des maquettes (docs/maquettes/README.md), au chiffre près.
   */
  test("les couleurs sont celles des maquettes, en clair et en sombre", () => {
    const [, light] = THEMES[0];
    const [, dark] = THEMES[1];
    const expected = {
      "--background": ["#ffffff", "#10101c"],
      "--foreground": ["#141428", "#ececf6"],
      "--muted-foreground": ["#3d3d55", "#c4c4d8"],
      "--primary": ["#000091", "#000091"],
      "--link": ["#000091", "#9a9aff"],
      "--primary-hover": ["#1212ff", "#1212ff"],
      "--decision": ["#e1000f", "#e1000f"],
      "--destructive": ["#ce0500", "#ff7b7b"],
      "--success": ["#18753c", "#3fc27a"],
      "--border": ["#dcdce6", "#2e2e44"],
      "--sidebar": ["#f6f6f6", "#16161f"],
      "--radius": ["0rem", undefined],
    } as const;
    for (const [token, [inLight, inDark]] of Object.entries(expected)) {
      expect([token, light.get(token)]).toEqual([token, inLight]);
      if (inDark) expect([token, dark.get(token)]).toEqual([token, inDark]);
    }
  });

  /*
   * Menus, pickers and comboboxes mark the highlighted row with `--accent` on `--popover`, and some
   * rows sit straight on `--background`. When the accent equals either surface the highlight
   * vanishes, which is how dark mode's menus first shipped.
   */
  test.each(THEMES)(
    "%s: --accent differs from --popover and --background",
    (_, tokens) => {
      const accent = tokens.get("--accent");
      expect(accent).toBeDefined();
      expect(accent).not.toBe(tokens.get("--popover"));
      expect(accent).not.toBe(tokens.get("--background"));
    },
  );

  // A stock shadcn theme drops in: no token beyond shadcn's own, the success color and the
  // empty-state pattern's.
  test.each(THEMES)("%s: declares only shadcn's tokens", (_, tokens) => {
    const extra = [...tokens.keys()].filter(
      (token) =>
        !SHADCN_TOKEN.test(token) &&
        token !== "--success" &&
        !token.startsWith("--empty-pattern") &&
        // Escouade : survol du bouton principal, rouge des décisions, liens, bandeau bleu.
        ![
          "--primary-hover",
          "--decision",
          "--decision-surface",
          "--link",
          "--band",
          "--band-foreground",
          "--band-height",
        ].includes(token),
    );
    expect(extra).toEqual([]);
  });

  // Un bouton secondaire ou un badge se distingue de la carte sur laquelle il est posé.
  test.each(THEMES)(
    "%s: secondary and muted fills differ from cards",
    (_, tokens) => {
      expect(tokens.get("--secondary")).not.toBe(tokens.get("--card"));
      expect(tokens.get("--muted")).not.toBe(tokens.get("--card"));
    },
  );

  test("skins start with the empty-state pattern off", () => {
    expect(
      declared(read("../src/skins/skins.css"), ":root[data-skin]").get(
        "--empty-pattern-opacity",
      ),
    ).toBe("0");
  });
});

describe("fonts", () => {
  const styles = read("../src/styles.css");

  // OpenDuet is set in Inter.
  test("Inter still loads", () => {
    expect(styles).toContain('@import "@fontsource-variable/inter"');
  });
});

describe("the extension", () => {
  test("theme.css, which the extension's pages import, has no default-skin blocks", () => {
    expect(theme).not.toContain(":root:not([data-skin])");
  });
});
