// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";
import { compile } from "tailwindcss";

/*
 * #528 : l'anneau de focus se voit, à 3:1 au moins sur la surface où il est dessiné, en clair et en
 * sombre (WCAG 2.2, 1.4.11 contraste non textuel ; RGAA 10.7). À 50 % d'opacité, `--ring` tombait à
 * 2,2:1 sur blanc et à 2,7:1 sur une carte sombre : l'anneau est donc dessiné à pleine opacité.
 *
 * La lecture des jetons reprend celle de `design-tokens.test.ts`, qui n'exporte rien.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

/** Les propriétés déclarées dans un bloc dont la liste de sélecteurs comprend `selector`. */
function declared(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = block[1].split(";").at(-1) ?? "";
    const heads = prelude.split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(token[1], token[2].trim());
    }
  }
  return tokens;
}

/** Une couleur `#rrggbb` d'un thème ; un jeton absent ou d'une autre forme fait échouer le test. */
function hex(tokens: Map<string, string>, token: string) {
  const value = tokens.get(token) ?? "";
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${token}: ${value}`);
  return value;
}

/** Luminance relative, WCAG 2.2. */
function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const c = Number.parseInt(color.slice(index, index + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function ratio(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/*
 * Les sources de l'app (`.ts`, `.tsx`, `.css`), lues une fois. Un délai plus long que les 5 s par
 * défaut, comme dans `design-tokens.test.ts` : sous Windows et sous charge, la lecture les dépasse.
 */
let sourceCache: [file: string, text: string][] | undefined;
function sources() {
  const root = new URL("../src/", import.meta.url);
  sourceCache ??= [
    ...new Glob("**/*.{ts,tsx,css}").scanSync(fileURLToPath(root)),
  ].map((file) => {
    const path = file.replaceAll("\\", "/");
    return [path, readFileSync(new URL(path, root), "utf8")];
  });
  return sourceCache;
}
const SCAN_TIMEOUT = 30_000;

/**
 * Les classes d'un texte : séparées par des blancs, des guillemets, un point-virgule (`@apply`) ou une
 * parenthèse d'appel (`cn(`). Une parenthèse collée à une classe en fait partie : la syntaxe de
 * Tailwind 4 pour une variable, `ring-(--ring)/50`, est une seule classe.
 */
const classes = (text: string) =>
  text.match(/[^\s"'`;,()]+(?:\([^()\s"'`;,]*\)[^\s"'`;,()]*)*/g) ?? [];

/*
 * Un anneau ou un contour de focus à opacité réduite : `ring-ring/50` ou `outline-ring/50`, avec ou
 * sans variante, et toute couleur d'anneau ou de contour à opacité réduite posée par un état de focus
 * (`focus-visible:ring-destructive/20`, `has-[>input:focus-visible]:ring-ring/50`…). Les anneaux d'un
 * autre état (`aria-invalid:ring-destructive/20`) et les filets (`ring-foreground/10`) n'en sont pas.
 */
function reducedFocusRing(name: string) {
  if (/^(?:.*:)?(?:ring|outline)-(?:ring|\(--ring\))\/\d+$/.test(name))
    return true;
  const match = name.match(
    /^(.*):(ring|outline)-([a-z0-9-]+|\(--[\w-]+\))\/\d+$/,
  );
  if (!match) return false;
  const [, variants = "", , color = ""] = match;
  return /focus/.test(variants) && !color.startsWith("offset");
}

describe("anneau de focus (#528)", () => {
  test("la règle reconnaît un anneau de focus à opacité réduite", () => {
    for (const name of [
      "focus-visible:ring-ring/50",
      "[button,a]:focus-visible:ring-ring/50",
      "has-[>input:focus-visible]:ring-ring/50",
      "focus-within:ring-ring/50",
      "outline-ring/50",
      "focus-visible:ring-destructive/20",
      "dark:focus-visible:ring-destructive/40",
      "focus-visible:ring-openduet-accent/40",
      "focus-visible:outline-ring/30",
      "focus-visible:ring-(--ring)/50",
      "ring-(--ring)/50",
      "has-[>input:focus-visible]:ring-(--ring)/50",
      "focus-visible:ring-(--destructive)/20",
    ])
      expect([name, reducedFocusRing(name)]).toEqual([name, true]);
    for (const name of [
      "focus-visible:ring-ring",
      "outline-ring",
      "ring-ring",
      "aria-invalid:ring-destructive/20",
      "dark:aria-invalid:ring-destructive/40",
      "ring-foreground/10",
      "ring-primary/40",
      "focus-visible:border-destructive/40",
      "focus-visible:ring-offset-background/50",
      "focus-visible:ring-(--ring)",
      "aria-invalid:ring-(--destructive)/20",
    ])
      expect([name, reducedFocusRing(name)]).toEqual([name, false]);
  });

  test("une classe à parenthèses reste une seule classe, et un appel se coupe", () => {
    expect(
      classes('cn("focus-visible:ring-(--ring)/50 border", other)'),
    ).toEqual(["cn", "focus-visible:ring-(--ring)/50", "border", "other"]);
  });

  test(
    "aucune source de l'app ne dessine un anneau de focus à opacité réduite",
    () => {
      const found: string[] = [];
      const files = sources();
      for (const [file, text] of files) {
        for (const name of classes(text))
          if (reducedFocusRing(name)) found.push(`${file} ${name}`);
      }
      expect(files.length).toBeGreaterThan(100);
      expect(found).toEqual([]);
    },
    SCAN_TIMEOUT,
  );

  /*
   * Un champ invalide porte un anneau d'erreur (`aria-invalid:ring-destructive/20`). Tailwind écrit les
   * variantes d'attribut (`aria-*`) après `focus-visible:ring-ring`, à la même spécificité : l'anneau
   * d'erreur l'emporte, et le champ ne change pas quand il prend le focus. Chaque liste de classes qui
   * pose un anneau d'erreur `aria-invalid` pose donc aussi l'anneau de focus pour le champ invalide qui
   * a le focus, avec le même préfixe `dark:` : la règle sombre de l'erreur l'emporterait sinon en
   * sombre. `user-invalid:` est une pseudo-classe, que Tailwind écrit avant `focus-visible:` : le focus
   * l'emporte déjà sur elle.
   */
  test(
    "un champ invalide qui prend le focus montre l'anneau de focus",
    () => {
      const missing: string[] = [];
      let invalidRings = 0;
      for (const [file, text] of sources()) {
        if (!file.endsWith(".tsx")) continue;
        for (const literal of text.matchAll(/"([^"\n]*)"|`([^`]*)`/g)) {
          const names = classes(literal[1] ?? literal[2] ?? "");
          for (const name of names) {
            const variants = name.match(/^(.*):ring-[a-z-]+\/\d+$/)?.[1] ?? "";
            if (!/aria-invalid/.test(variants) || /focus/.test(variants))
              continue;
            invalidRings += 1;
            const dark = variants.startsWith("dark:");
            const focused = names.some(
              (other) =>
                other.startsWith("dark:") === dark &&
                other.endsWith(":ring-ring") &&
                /focus/.test(other) &&
                /aria-invalid/.test(other),
            );
            if (!focused) missing.push(`${file} ${name}`);
          }
        }
      }
      expect(invalidRings).toBeGreaterThanOrEqual(9);
      expect(missing).toEqual([]);
    },
    SCAN_TIMEOUT,
  );

  const theme = read("../src/theme.css");
  const THEMES = [
    ["clair", declared(theme, ":root")],
    ["sombre", declared(theme, ".dark")],
  ] as const;

  /*
   * Chaque surface où se pose un champ, un bouton ou une ligne qui prend le focus. Les fonds d'état
   * (`--warning-surface`, `--decision-surface`, `--success-surface`) portent des avis avec un bouton
   * ou un lien. La barre latérale dessine `ring-sidebar-ring`, sur la ligne au repos et choisie.
   */
  const RINGS: [ring: string, surfaces: string[]][] = [
    [
      "--ring",
      [
        "--background",
        "--card",
        "--popover",
        "--secondary",
        "--muted",
        "--accent",
        "--sidebar",
        "--sidebar-accent",
        "--warning-surface",
        "--decision-surface",
        "--success-surface",
      ],
    ],
    ["--sidebar-ring", ["--sidebar", "--sidebar-accent"]],
  ];

  test.each(THEMES)(
    "%s : l'anneau de focus à 3:1 sur chaque surface",
    (_, tokens) => {
      const failures: string[] = [];
      for (const [ring, surfaces] of RINGS) {
        for (const surface of surfaces) {
          const value = ratio(hex(tokens, ring), hex(tokens, surface));
          if (value < 3)
            failures.push(`${ring} sur ${surface} ${value.toFixed(2)} < 3`);
        }
      }
      expect(failures).toEqual([]);
    },
  );

  /*
   * Le bandeau bleu nuit garde le même fond en clair et en sombre ; --ring du thème clair n'y fait
   * que 2,5:1. Le bandeau prend donc son propre anneau, lu ici dans son bloc et résolu dans chaque
   * thème.
   */
  test.each(THEMES)(
    "%s : l'anneau de focus à 3:1 sur le bandeau",
    (_, tokens) => {
      const band = declared(theme, ".escouade-band").get("--ring") ?? "";
      const reference = band.match(/^var\((--[\w-]+)\)$/)?.[1];
      const ring = reference ? hex(tokens, reference) : band;
      expect(ring).toMatch(/^#[0-9a-f]{6}$/i);
      expect(ratio(ring, hex(tokens, "--band"))).toBeGreaterThanOrEqual(3);
    },
  );

  /*
   * Le contour natif est à pleine opacité de --ring : la règle de base de tous les éléments, et le
   * contour de 3 px des liens et des boutons qui n'ont pas `outline-none`. En couleurs forcées, le
   * navigateur retire l'ombre de l'anneau : un contour aux couleurs du système le remplace.
   */
  test("le contour de focus est à pleine opacité, et visible en couleurs forcées", () => {
    const text = theme.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(text).toMatch(/\*\s*\{\s*@apply border-border outline-ring;/);
    expect(text).toMatch(
      /\[role="button"\]:focus-visible\s*\{\s*outline: 3px solid var\(--ring\);/,
    );
    const forced = text.slice(text.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(
      /^@media \(forced-colors: active\) \{\s*:focus-visible\s*\{\s*outline: 2px solid CanvasText;/,
    );
  });
});

/*
 * L'anneau dans une réponse de collègue IA (#528, revue de la PR 543). La feuille de CopilotKit,
 * importée par `main.tsx` avant `styles.css`, redéfinit `--ring` en gris sous `[data-copilotkit]`,
 * hors couche, et son bouton « Copier » dessine l'anneau à 50 %. `theme.css` reprend les deux. Le
 * test lit la feuille de CopilotKit telle qu'elle est livrée, et la feuille de l'app compilée par
 * Tailwind comme le fait sa construction, puis rejoue la cascade sur ces règles : la couche (une règle
 * hors couche l'emporte sur une règle dans une couche), puis la spécificité, puis l'ordre.
 */
const APP = join(import.meta.dir, "..");

/** Où `@import "<paquet>[/<fichier>]"` arrive, par l'export `style` du paquet, comme le lit Vite. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name ?? ""),
    join(APP, "..", "node_modules", name ?? ""),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? "").length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** La feuille de l'app, construite par Tailwind sans classe d'utilité : ses règles écrites à la main. */
async function appStylesheet(): Promise<string> {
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
  return compiler.build([]);
}

type Rule = {
  selector: string;
  body: string;
  layered: boolean;
  order: number;
};

/** Les règles d'une feuille, chacune avec sa liste de sélecteurs et la couche qui l'enferme, ou non. */
function rules(css: string, order: number): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Rule[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") {
      stack.push(
        text.slice(start, index).trim().split(";").at(-1)?.trim() ?? "",
      );
      start = index + 1;
    } else if (char === "}") {
      const prelude = stack.pop() ?? "";
      if (!prelude.startsWith("@"))
        found.push({
          selector: prelude,
          body: text.slice(start, index),
          layered: stack.some((at) => at.startsWith("@layer")),
          order,
        });
      start = index + 1;
    } else if (char === ";" && stack.length > 0 && text[start - 1] === "}") {
      start = index + 1;
    }
  }
  return found;
}

/** Spécificité d'un sélecteur simple : (identifiants, classes, attributs et pseudo-classes, éléments). */
function specificity(selector: string): [number, number, number] {
  const bare = selector.replace(/\\./g, "x");
  const ids = (bare.match(/#[\w-]+/g) ?? []).length;
  const classesAndAttributes = (
    bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) ?? []
  ).length;
  const elements = (
    bare
      .replace(/\[[^\]]*\]|\([^)]*\)/g, "")
      .match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []
  ).length;
  return [ids, classesAndAttributes, elements];
}

/** La règle qui l'emporte, parmi celles qui posent la même propriété sur le même élément. */
function winner(candidates: { rule: Rule; selector: string }[]) {
  return [...candidates]
    .sort((a, b) => {
      if (a.rule.layered !== b.rule.layered) return a.rule.layered ? -1 : 1;
      const [x, y] = [specificity(a.selector), specificity(b.selector)];
      for (let index = 0; index < 3; index += 1)
        if ((x[index] ?? 0) !== (y[index] ?? 0))
          return (x[index] ?? 0) - (y[index] ?? 0);
      return a.rule.order - b.rule.order;
    })
    .at(-1);
}

/** Les règles qui posent `property`, pour les sélecteurs qui satisfont `matches`. */
function setting(
  all: Rule[],
  property: string,
  matches: (selector: string) => boolean,
) {
  const pattern = new RegExp(
    `(?:^|;)\\s*${property.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+)`,
  );
  return all.flatMap((rule) => {
    const value = rule.body.match(pattern)?.[1]?.trim();
    if (value === undefined) return [];
    return rule.selector
      .split(",")
      .map((selector) => selector.trim())
      .filter(matches)
      .map((selector) => ({ rule, selector, value }));
  });
}

describe("l'anneau de focus dans une réponse de collègue IA (#528)", () => {
  let all: Rule[] = [];
  const copilotkit = readFileSync(
    Bun.resolveSync("@copilotkit/react-core/v2/styles.css", APP),
    "utf8",
  );

  // Rempli avant le bloc, pour que chaque test passe aussi seul, dans n'importe quel ordre.
  beforeAll(async () => {
    // Dans l'ordre de `main.tsx` : CopilotKit, puis la feuille de l'app.
    all = [...rules(copilotkit, 0), ...rules(await appStylesheet(), 1)];
  }, SCAN_TIMEOUT);

  test(
    "la feuille de CopilotKit pose bien un anneau gris et un anneau à 50 % : ce que l'app reprend",
    () => {
      const grey = setting(all, "--ring", (selector) =>
        /\[data-copilotkit\]/.test(selector),
      ).filter(({ rule }) => rule.order === 0);
      expect(grey.length).toBeGreaterThanOrEqual(2);
      expect(
        setting(all, "--tw-ring-color", (selector) =>
          selector.includes("ring-ring\\/50"),
        ).some(({ rule, value }) => rule.order === 0 && /50%/.test(value)),
      ).toBe(true);
      // Et le contour à 50 %, posé sur tout ce que contient une réponse.
      expect(
        setting(all, "outline-color", (selector) =>
          /^\[data-copilotkit\] \*$/.test(selector),
        ).some(({ rule, value }) => rule.order === 0 && /50%/.test(value)),
      ).toBe(true);
    },
    SCAN_TIMEOUT,
  );

  test("sous [data-copilotkit], le contour du navigateur est l'anneau d'Escouade entier, pas à 50 %", () => {
    // Le `<summary>` d'une ligne d'outil, le `<pre>` d'un bloc de code qui déborde : ils gardent le
    // contour du navigateur, sans classe de focus, et prennent la couleur de cette règle.
    for (const target of ["[data-copilotkit]", "[data-copilotkit] *"]) {
      const won = winner(
        setting(all, "outline-color", (selector) => selector === target),
      );
      const value =
        won && setting([won.rule], "outline-color", () => true)[0]?.value;
      expect([target, won?.rule.order, won?.rule.layered, value]).toEqual([
        target,
        1,
        true,
        "var(--ring)",
      ]);
    }
  });

  test("sous [data-copilotkit], en clair comme en sombre, --ring est celui d'Escouade", () => {
    for (const theme of ["clair", "sombre"]) {
      const applies = (selector: string) =>
        /\[data-copilotkit\]/.test(selector) &&
        (theme === "sombre" || !/\.dark/.test(selector));
      const won = winner(setting(all, "--ring", applies));
      // Hérité du parent : l'anneau d'Escouade, que `theme.css` résout dans chaque thème.
      expect([
        theme,
        won?.rule.order,
        won && setting([won.rule], "--ring", () => true)[0]?.value,
      ]).toEqual([theme, 1, "inherit"]);
    }
  });

  test("le bouton « Copier » d'une réponse dessine son anneau à pleine opacité", () => {
    const won = winner(
      setting(all, "--tw-ring-color", (selector) =>
        selector.includes("ring-ring\\/50:focus-visible"),
      ),
    );
    expect(won?.rule.order).toBe(1);
    expect(
      setting(won ? [won.rule] : [], "--tw-ring-color", () => true)[0]?.value,
    ).toBe("var(--ring)");
  });
});
