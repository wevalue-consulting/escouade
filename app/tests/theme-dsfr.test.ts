// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  MARIANNE_FILES,
  MARIANNE_PATH,
  MARIANNE_STYLESHEET,
} from "@openbot/shared/app-theme";
import { compile } from "tailwindcss";

/**
 * Escouade (#3) : le thème DSFR (OPENBOT_THEME=dsfr), réservé aux services de l'État.
 *
 * Ce que ce test tient :
 * - les couleurs sont celles du DSFR 1.15.4, jeton par jeton, chacune dans son rôle et sans aucune
 *   retouche (§4 et §14 des modalités) ; les paires qu'elles ne portent pas à l'AA dans les
 *   composants d'Escouade sont listées une à une par design-tokens.test.ts ;
 * - le thème redonne chaque jeton du thème Escouade, en clair et en sombre : aucune couleur d'Escouade
 *   ne passe sous le DSFR ;
 * - sans `data-theme="dsfr"`, aucune de ses règles ne s'applique : sans la variable, rien ne change ;
 * - aucune requête vers un CDN : la feuille de l'application, compilée par Tailwind comme au build,
 *   ne nomme que des fichiers de sa propre origine (la page servie : server/tests/app-theme.test.ts) ;
 * - ni Marianne ni le bloc-marque ne sont livrés.
 */

const APP = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");
const uncommented = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Chaque propriété déclarée dans un bloc dont la liste de sélecteurs contient `selector`. */
function declared(css: string, selector: string) {
  const tokens = new Map<string, string>();
  for (const block of uncommented(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = block[1].split(";").at(-1) ?? "";
    if (
      !prelude
        .split(",")
        .map((head) => head.trim())
        .includes(selector)
    )
      continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))
      tokens.set(token[1], token[2].trim());
  }
  return tokens;
}

const theme = read("src/theme.css");
const dsfr = read("src/themes/dsfr.css");
const LIGHT = declared(dsfr, ':root[data-theme="dsfr"]');
const DARK = declared(dsfr, ':root[data-theme="dsfr"].dark');

describe("thème DSFR : les couleurs", () => {
  /*
   * Les valeurs du DSFR 1.15.4 (GouvernementFR/dsfr, src/module/color/variable), clair puis sombre,
   * avec le nom du jeton de décision qu'elles reprennent. Une valeur qui change ici se relit contre
   * la source du DSFR.
   */
  const EXPECTED: Record<string, [light: string, dark: string, dsfr: string]> =
    {
      "--background": ["#ffffff", "#161616", "background-default-grey"],
      "--foreground": ["#3a3a3a", "#cecece", "text-default-grey"],
      "--card-foreground": ["#3a3a3a", "#cecece", "text-default-grey"],
      "--popover-foreground": ["#3a3a3a", "#cecece", "text-default-grey"],
      "--card": ["#ffffff", "#161616", "background-default-grey"],
      "--popover": ["#ffffff", "#242424", "background-overlap-grey"],
      "--primary": ["#000091", "#8585f6", "background-action-high-blue-france"],
      "--primary-foreground": [
        "#f5f5fe",
        "#000091",
        "text-inverted-blue-france",
      ],
      "--primary-hover": [
        "#1212ff",
        "#b1b1f9",
        "background-action-high-blue-france-hover",
      ],
      "--secondary": ["#f6f6f6", "#1e1e1e", "background-alt-grey"],
      "--muted": ["#f6f6f6", "#1e1e1e", "background-alt-grey"],
      "--secondary-foreground": ["#161616", "#ffffff", "text-label-grey"],
      "--muted-foreground": ["#666666", "#929292", "text-mention-grey"],
      "--accent": ["#ececfe", "#21213f", "background-contrast-blue-france"],
      "--accent-foreground": ["#161616", "#ffffff", "text-title-grey"],
      "--destructive": ["#ce0500", "#ff5655", "text-default-error"],
      "--decision": ["#d64d00", "#d64d00", "warning-main-525"],
      "--decision-surface": [
        "#ffe9e6",
        "#361e19",
        "background-contrast-warning",
      ],
      "--success": ["#18753c", "#27a658", "text-default-success"],
      "--success-surface": [
        "#b8fec9",
        "#19271d",
        "background-contrast-success",
      ],
      "--warning": ["#b34000", "#fc5d00", "text-default-warning"],
      "--warning-surface": [
        "#ffe9e6",
        "#361e19",
        "background-contrast-warning",
      ],
      "--link": ["#000091", "#8585f6", "text-action-high-blue-france"],
      "--border": ["#dddddd", "#353535", "border-default-grey"],
      "--input": ["#3a3a3a", "#cecece", "border-plain-grey"],
      "--ring": ["#0a76f6", "#0a76f6", "focus"],
      "--sidebar": ["#f6f6f6", "#1e1e1e", "background-alt-grey"],
      "--sidebar-foreground": ["#3a3a3a", "#cecece", "text-default-grey"],
      "--sidebar-accent-foreground": ["#161616", "#ffffff", "text-title-grey"],
      "--band": ["#ffffff", "#161616", "background-default-grey"],
      "--band-foreground": ["#161616", "#ffffff", "text-title-grey"],
    };

  test("chaque jeton prend la couleur du DSFR, en clair et en sombre", () => {
    for (const [token, [light, dark]] of Object.entries(EXPECTED)) {
      expect([token, LIGHT.get(token)]).toEqual([token, light]);
      expect([token, DARK.get(token)]).toEqual([token, dark]);
    }
  });

  test("les coins du DSFR : boutons droits, le reste à peine arrondi", () => {
    expect(LIGHT.get("--radius")).toBe("0.25rem");
    expect(LIGHT.get("--button-radius")).toBe("0");
  });

  /*
   * `:root[data-theme="dsfr"]` l'emporte sur le `.dark` de theme.css : un jeton que le sombre du DSFR
   * ne redonnerait pas prendrait en sombre sa valeur claire. Et un jeton que le DSFR ne redonnerait
   * pas du tout garderait la couleur d'Escouade.
   */
  test("le DSFR redonne chaque jeton du thème Escouade, en clair et en sombre", () => {
    const keys = (tokens: Map<string, string>) => [...tokens.keys()].sort();
    // La hauteur du bandeau et le motif des états vides (éteint) ne sont pas des couleurs du thème.
    const light = keys(declared(theme, ":root")).filter(
      (token) => token !== "--band-height" && token !== "--empty-pattern",
    );
    const dark = keys(declared(theme, ".dark"));
    expect(keys(LIGHT)).toEqual(light);
    expect(keys(DARK)).toEqual(dark);
  });

  test("chaque couleur est une valeur écrite, jamais une teinte de la palette de Tailwind", () => {
    const notColors = [
      "--radius",
      "--button-radius",
      "--empty-pattern-opacity",
    ];
    const colors = [LIGHT, DARK].flatMap((tokens) =>
      [...tokens].filter(([token]) => !notColors.includes(token)),
    );
    // Les deux blocs, tous leurs jetons de couleur : 42 en clair, 42 en sombre.
    expect(colors.length).toBe(84);
    expect(colors.filter(([, value]) => !/^#[0-9a-f]{6}$/.test(value))).toEqual(
      [],
    );
  });
});

describe("thème DSFR : sans la variable, rien ne change", () => {
  /*
   * Chaque règle de dsfr.css est sous `[data-theme="dsfr"]`, que seul le serveur pose avec
   * OPENBOT_THEME=dsfr. Sans lui, la feuille ne fait rien : ni règle, ni police, ni fichier demandé.
   */
  test('chaque règle de dsfr.css est sous data-theme="dsfr"', () => {
    const css = uncommented(dsfr);
    const selectors: string[] = [];
    for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const prelude = (block[1].split(";").at(-1) ?? "")
        .replace(/@layer base\s*$/, "")
        .trim();
      // Les virgules dans `:is(…)` ne séparent pas deux sélecteurs.
      for (const selector of prelude.split(/,(?![^(]*\))/))
        selectors.push(selector.trim());
    }
    expect(selectors.length).toBeGreaterThan(5);
    expect(
      selectors.filter((selector) => !selector.includes('[data-theme="dsfr"]')),
    ).toEqual([]);
    expect(css).not.toMatch(/@font-face|@import|url\(/);
  });

  test("la feuille de l'application l'importe, après le thème Escouade et les habillages", () => {
    const imports = [
      ...uncommented(read("src/styles.css")).matchAll(/@import\s+"([^"]+)"/g),
    ].map((match) => match[1]);
    const theme = imports.indexOf("./theme.css");
    const dsfr = imports.indexOf("./themes/dsfr.css");
    expect(theme).toBeGreaterThanOrEqual(0);
    expect(dsfr).toBeGreaterThan(theme);
    // Un habillage importé après le DSFR l'emporterait sur lui, à spécificité égale.
    expect(
      imports.slice(dsfr + 1).filter((path) => path.startsWith("./skins/")),
    ).toEqual([]);
  });

  test("la page de l'application ne pose aucun thème d'elle-même", () => {
    const index = read("index.html");
    expect(index).not.toContain("data-theme");
    expect(index).not.toContain("marianne");
  });
});

/** Où `@import "<paquet>[/<fichier>]"` mène, par l'export `style` du paquet, comme Vite le lit. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** La feuille de l'application, compilée par Tailwind comme au build, avec ces classes. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

/** Une adresse d'une autre origine : un schéma (`https:`), ou `//hôte`. */
const elsewhere = (address: string) =>
  /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(address) && !address.startsWith("data:");

/** Chaque adresse qu'une feuille fait demander : `url(…)` et `@import`. */
function addresses(css: string): string[] {
  const found: string[] = [];
  for (const match of uncommented(css).matchAll(
    /url\(\s*(['"]?)([^'")]*)\1\s*\)/g,
  ))
    found.push(match[2] ?? "");
  for (const match of uncommented(css).matchAll(
    /@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g,
  ))
    found.push(match[1] ?? "");
  return found;
}

describe("thème DSFR : aucune requête vers un CDN", () => {
  test("la feuille compilée ne nomme que des fichiers de l'application", async () => {
    const css = await stylesheet([
      "font-sans",
      "font-heading",
      "bg-primary",
      "text-destructive",
    ]);
    // Le thème DSFR est bien dans la feuille livrée…
    expect(css).toContain(':root[data-theme="dsfr"]');
    expect(css).toContain("--dsfr-font: Marianne, arial, sans-serif");
    // …et rien de ce qu'elle fait demander n'est ailleurs.
    const urls = addresses(css);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter(elsewhere)).toEqual([]);
    // Hors commentaires (la licence de Tailwind en tête), aucune adresse web, sauf l'espace de noms
    // des SVG en ligne, qui n'est jamais demandé.
    expect(uncommented(css)).not.toMatch(
      /https?:\/\/(?!www\.w3\.org\/2000\/svg)/,
    );
  }, 30_000);

  /*
   * La feuille compilée nomme DM Sans à quelques endroits : des règles hors des utilitaires, et des
   * variables. Le DSFR repose sa police sur chacun : un endroit de plus qui nommerait DM Sans
   * resterait en DM Sans sous le DSFR sans que personne le voie.
   */
  test("chaque règle et chaque variable qui nomme DM Sans est reprise par le DSFR", async () => {
    const css = uncommented(await stylesheet(["font-sans", "font-heading"]));
    const rules: string[] = [];
    const variables = new Set<string>();
    for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = (block[1].split(/[;}]/).at(-1) ?? "")
        .trim()
        .replace(/\s+/g, " ");
      if (selector === "@font-face") continue;
      const body = block[2] ?? "";
      if (/(?<![\w-])font(?:-family)?\s*:[^;]*DM Sans/.test(body))
        rules.push(selector);
      for (const match of body.matchAll(/(--[\w-]+)\s*:[^;]*DM Sans/g))
        variables.add(match[1] ?? "");
    }
    expect(rules.sort()).toEqual([
      ".font-heading",
      ".font-sans",
      "body",
      "html",
    ]);
    for (const selector of ["body", ".font-sans", ".font-heading"])
      expect(dsfr).toContain(`html[data-theme="dsfr"] ${selector}`);
    expect(dsfr).toMatch(/^html\[data-theme="dsfr"\],$/m);
    // Les titres et le bandeau prennent `var(--font-heading)`, le reste de Tailwind ses variables.
    expect([...variables].sort()).toEqual([
      "--default-font-family",
      "--font-heading",
      "--font-sans",
    ]);
    const redeclared = declared(dsfr, 'html[data-theme="dsfr"]');
    for (const variable of variables)
      expect([variable, redeclared.get(variable)]).toEqual([
        variable,
        "var(--dsfr-font)",
      ]);
  }, 30_000);

  test("la feuille de Marianne ne nomme que ses fichiers, sur l'origine de l'application", () => {
    const css = read(`public${MARIANNE_STYLESHEET}`);
    const urls = addresses(css);
    expect(urls.sort()).toEqual(
      MARIANNE_FILES.map((file) => `${MARIANNE_PATH}${file}`).sort(),
    );
    expect(urls.filter(elsewhere)).toEqual([]);
    expect(uncommented(css)).not.toContain("local(");
  });
});

describe("thème DSFR : ni Marianne ni le bloc-marque ne sont livrés", () => {
  /** Tous les fichiers de l'app, hors dépendances et build. */
  function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", "dist"].includes(entry.name)) return [];
      const path = join(dir, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    });
  }

  test("aucun fichier de police Marianne dans l'application", () => {
    const fonts = files(APP).filter((path) =>
      /marianne[^/]*\.(woff2?|ttf|otf|eot)$/i.test(path),
    );
    expect(fonts).toEqual([]);
    expect(existsSync(join(APP, "public", MARIANNE_PATH))).toBe(false);
  });

  test("le bandeau reste celui d'Escouade : ni bloc-marque, ni devise", () => {
    const sources = files(join(APP, "src"))
      .filter((path) => /\.(tsx?|css)$/.test(path))
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    expect(sources).not.toMatch(
      /fr-logo|fr-header__brand|Liberté[\s\S]{0,20}Égalité/,
    );
  });
});
